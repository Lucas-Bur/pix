import { Effect, Layer, Redacted, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

import { InferenceError } from "../domain/errors.js"
import { managesReranker, RERANKER_MODEL } from "../domain/llama-models.js"
import { Reranker } from "../domain/ports.js"
import { makeRestartable } from "../lib/restartable.js"
import { acquireLlama } from "./model-server.js"

const RankResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      relevance_score: Schema.Finite,
    }),
  ),
})

/** Rank candidates through the local llama.cpp rank-pooling API. */
export const LlamaRerankerLive = Layer.effect(
  Reranker,
  Effect.gen(function* () {
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const managed = yield* makeRestartable(acquireLlama(RERANKER_MODEL))
    const rankAt = (
      url: string,
      apiKey: Redacted.Redacted<string> | undefined,
      query: string,
      documents: readonly string[],
    ) =>
      Effect.gen(function* () {
        const request = yield* HttpClientRequest.post(new URL("/v1/rerank", url)).pipe(
          HttpClientRequest.bodyJson({ query, documents, top_n: documents.length }),
        )
        const { results } = yield* http
          .execute(
            apiKey ? HttpClientRequest.bearerToken(request, Redacted.value(apiKey)) : request,
          )
          .pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(RankResponse)),
            Effect.timeout("30 seconds"),
          )
        const indexes = new Set(results.map(({ index }) => index))
        if (
          results.length !== documents.length ||
          indexes.size !== documents.length ||
          results.some(({ index }) => index < 0 || index >= documents.length)
        ) {
          return yield* new InferenceError({
            message: "llama-server returned invalid reranker candidate indices",
          })
        }
        return [...results]
          .sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index)
          .map(({ index, relevance_score }) => ({ index, score: relevance_score }))
      }).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.mapError(
          (cause) =>
            new InferenceError({
              message: `Reranking failed: ${cause.message}`,
              cause,
            }),
        ),
      )
    return {
      prepare: (settings) => (managesReranker(settings) ? Effect.asVoid(managed.get) : Effect.void),
      rank: (settings, query, documents) =>
        managesReranker(settings)
          ? managed
              .use(({ url, apiKey }) => rankAt(url, apiKey, query, documents))
              .pipe(
                Effect.catchTag("ModelLoadError", (cause) =>
                  Effect.fail(
                    new InferenceError({ message: `Reranking failed: ${cause.message}`, cause }),
                  ),
                ),
              )
          : rankAt(settings.url, undefined, query, documents),
    }
  }),
).pipe(Layer.provide(FetchHttpClient.layer))
