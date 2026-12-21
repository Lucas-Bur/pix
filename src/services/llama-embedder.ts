import { OpenAiClient, OpenAiEmbeddingModel } from "@effect/ai-openai-compat"
import { Cache, Effect, Layer, Redacted, Schema } from "effect"
import { EmbeddingModel } from "effect/ai/EmbeddingModel"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

import { denseSettingsIdentity, type Config } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { InferenceError, ModelLoadError, TokenLimitError } from "../domain/errors.js"
import { Embedder } from "../domain/ports.js"

const ModelsSchema = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) })
const TokensSchema = Schema.Struct({ tokens: Schema.Array(Schema.Int) })
const timeout = "30 seconds"

/** Provide the Dense port from llama-server, with an optional runtime origin override. */
export const llamaEmbedderLayer = (
  config: Config["embedder"],
  server: NonNullable<Config["embedder"]["llamaServer"]>,
  verify = false,
  apiKey?: Redacted.Redacted<string>,
  device: ChannelDevice = { device: "external", fallbacks: [] },
) => {
  const { model, dtype } = config
  const { dimensions: dims, maxInputTokens, queryPrefix = "" } = server
  const baseUrl = new URL(server.url).origin
  const batchSize = Math.max(1, Math.floor(config.batchSize))
  const modelLayer = OpenAiEmbeddingModel.layer({
    model,
    config: { encoding_format: "float" },
  }).pipe(Layer.provide(OpenAiClient.layer({ apiUrl: `${baseUrl}/v1`, apiKey })))

  return Layer.effect(
    Embedder,
    Effect.gen(function* () {
      const provider = yield* EmbeddingModel
      const client = yield* HttpClient.HttpClient
      const http = HttpClient.filterStatusOk(
        apiKey
          ? HttpClient.mapRequest(client, HttpClientRequest.bearerToken(Redacted.value(apiKey)))
          : client,
      )
      const noRedirect = Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })
      const models = yield* http.get(`${baseUrl}/v1/models`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(ModelsSchema)),
        noRedirect,
        Effect.timeout(timeout),
        Effect.mapError(
          (cause) =>
            new ModelLoadError({
              message: `Could not read models from llama-server at ${baseUrl}`,
              model,
              cause,
            }),
        ),
      )
      if (!models.data.some(({ id }) => id === model)) {
        return yield* new ModelLoadError({
          message: `llama-server at ${baseUrl} does not expose "${model}". Start it with the matching --alias.`,
          model,
        })
      }

      const lookup = (text: string) =>
        HttpClientRequest.post(`${baseUrl}/tokenize`).pipe(
          HttpClientRequest.bodyJson({ content: text, add_special: true, parse_special: true }),
          Effect.flatMap(http.execute),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(TokensSchema)),
          Effect.map(({ tokens }) => tokens.length),
          noRedirect,
          Effect.timeout(timeout),
          Effect.mapError(
            (cause) => new InferenceError({ message: "llama-server tokenization failed", cause }),
          ),
        )
      // Reuse counts from chunking when those exact texts reach the embedding batch.
      const tokenCounts = yield* Cache.make({ capacity: 2048, lookup })
      const countTokens = (text: string) => Cache.get(tokenCounts, text)

      const checkInput = (text: string) =>
        Effect.gen(function* () {
          const actualTokens = yield* countTokens(text)
          if (actualTokens > maxInputTokens) {
            return yield* new TokenLimitError({
              message: `Dense input for "${model}" has ${actualTokens} tokens. The maximum is ${maxInputTokens}.`,
              model,
              actualTokens,
              limit: maxInputTokens,
              scope: "input",
            })
          }
        })

      const batchFor = (batchSize: number) => (texts: readonly string[]) =>
        Effect.gen(function* () {
          if (texts.length === 0) return []
          if (texts.length > batchSize) {
            return yield* new TokenLimitError({
              message: `Dense batch for "${model}" has ${texts.length} inputs. The maximum is ${batchSize}.`,
              model,
              actualTokens: texts.length,
              limit: batchSize,
              scope: "batch",
            })
          }
          yield* Effect.forEach(texts, checkInput, { concurrency: 8, discard: true })
          const { embeddings } = yield* provider.embedMany(texts).pipe(
            noRedirect,
            Effect.timeout(timeout),
            Effect.mapError(
              (cause) => new InferenceError({ message: "llama-server embedding failed", cause }),
            ),
          )
          if (embeddings.length !== texts.length) {
            return yield* new InferenceError({
              message: `llama-server returned ${embeddings.length} vectors for ${texts.length} inputs to "${model}"`,
            })
          }
          return yield* Effect.forEach(embeddings, ({ vector }) => {
            const values = Float32Array.from(vector)
            if (values.length !== dims || !values.every(Number.isFinite)) {
              return Effect.fail(
                new InferenceError({
                  message: `Expected a finite ${dims}-dimensional vector for "${model}" at ${baseUrl}, received ${values.length} dimensions. Check the loaded GGUF.`,
                }),
              )
            }
            return Effect.succeed({ vector: values, dims, dtype })
          })
        })

      const bound = (size: number) => {
        const batch = batchFor(size)
        return {
          limits: { model, hardTokenLimit: maxInputTokens, maxInputTokens },
          countTokens,
          embed: (text: string) =>
            batch([queryPrefix + text]).pipe(Effect.map((vectors) => vectors[0]!)),
          batch: (texts: readonly string[], limit = size) => batchFor(limit)(texts),
        }
      }
      if (verify) {
        yield* batchFor(1)(["pix embedding check"]).pipe(
          Effect.mapError(
            (cause) =>
              new ModelLoadError({
                model,
                message: cause.message,
                cause,
              }),
          ),
        )
      }
      return {
        ...bound(batchSize),
        settingsIdentity: denseSettingsIdentity(config),
        getDevice: Effect.succeed(device),
        createForDevice: (options) => Effect.succeed(bound(options.batchSize ?? batchSize)),
      }
    }),
  ).pipe(Layer.provide(modelLayer), Layer.provide(FetchHttpClient.layer))
}
