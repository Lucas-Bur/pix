import { OpenAiClient, OpenAiEmbeddingModel } from "@effect/ai-openai-compat"
import { Cache, type Duration, Effect, Layer, Redacted, Schema } from "effect"
import { EmbeddingModel } from "effect/ai/EmbeddingModel"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

import { denseSettingsIdentity, type Config } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { InferenceError, ModelLoadError, TokenLimitError } from "../domain/errors.js"
import { Embedder } from "../domain/ports.js"

const ModelsSchema = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) })
const TokensSchema = Schema.Struct({ tokens: Schema.Array(Schema.Int) })
const timeout = "30 seconds"

/** Check that a running server offers the model under its alias. */
export const checkServedModel = (
  http: HttpClient.HttpClient,
  baseUrl: string,
  model: string,
  limit: Duration.Input,
) =>
  Effect.gen(function* () {
    const { data } = yield* http.get(`${baseUrl}/v1/models`).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(ModelsSchema)),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout(limit),
      Effect.mapError(
        (cause) =>
          new ModelLoadError({
            message: `Could not read models from llama-server at ${baseUrl}`,
            model,
            cause,
          }),
      ),
    )
    if (!data.some(({ id }) => id === model)) {
      return yield* new ModelLoadError({
        message: `llama-server at ${baseUrl} does not expose "${model}". Start it with the matching --alias.`,
        model,
      })
    }
  })

/** Provide the Dense port from llama-server, with an optional runtime origin override. */
export const llamaEmbedderLayer = (
  config: Config["embedder"],
  server: Config["embedder"]["llamaServer"],
  verify = false,
  apiKey?: Redacted.Redacted<string>,
  device: ChannelDevice = { device: "external", fallbacks: [] },
) => {
  const { model } = config
  const { dimensions: dims, maxInputTokens, queryPrefix = "" } = server
  const baseUrl = new URL(server.url).origin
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
      yield* checkServedModel(http, baseUrl, model, timeout)
      // Cutting text can split an emoji in two. llama-server rejects a request with half of one.
      const lookup = (text: string) =>
        HttpClientRequest.post(`${baseUrl}/tokenize`).pipe(
          HttpClientRequest.bodyJson({
            content: text.toWellFormed(),
            add_special: true,
            parse_special: true,
          }),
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
            })
          }
        })

      const batch = (texts: readonly string[]) =>
        Effect.gen(function* () {
          if (texts.length === 0) return []
          yield* Effect.forEach(texts, checkInput, { concurrency: 8, discard: true })
          const { embeddings } = yield* provider
            .embedMany(texts.map((text) => text.toWellFormed()))
            .pipe(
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
            return Effect.succeed({ vector: values, dims })
          })
        })

      if (verify) {
        yield* batch(["pix embedding check"]).pipe(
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
        settingsIdentity: denseSettingsIdentity(config),
        limits: { model, maxInputTokens },
        countTokens,
        embed: (text) => batch([queryPrefix + text]).pipe(Effect.map((vectors) => vectors[0]!)),
        batch,
        getDevice: Effect.succeed(device),
      }
    }),
  ).pipe(Layer.provide(modelLayer), Layer.provide(FetchHttpClient.layer))
}
