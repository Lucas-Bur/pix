import { Effect, Layer, Redacted, Schema, Scope } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

import { InferenceError } from "../domain/errors.js"
import { managesReranker } from "../domain/llama-models.js"
import { Reranker } from "../domain/ports.js"
import { startManagedLlama } from "./managed-llama.js"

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
    const scope = yield* Scope.Scope
    const managedUrl = yield* Effect.cached(
      startManagedLlama("bge-reranker-v2-m3").pipe(Effect.provideService(Scope.Scope, scope)),
    )
    return {
      prepare: (settings) => (managesReranker(settings) ? Effect.asVoid(managedUrl) : Effect.void),
      rank: (settings, query, documents) =>
        Effect.gen(function* () {
          const runtime = managesReranker(settings) ? yield* managedUrl : undefined
          const url = runtime?.url ?? settings.url
          const request = yield* HttpClientRequest.post(new URL("/v1/rerank", url)).pipe(
            HttpClientRequest.bodyJson({ query, documents, top_n: documents.length }),
          )
          const { results } = yield* http
            .execute(
              runtime
                ? HttpClientRequest.bearerToken(request, Redacted.value(runtime.apiKey))
                : request,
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
        ),
    }
  }),
).pipe(Layer.provide(FetchHttpClient.layer))
