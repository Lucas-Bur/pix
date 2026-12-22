import { readFile } from "node:fs/promises"

import { Effect, Redacted, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"

import { InferenceError, ModelLoadError } from "../domain/errors.js"
import { ownTokenWeights } from "../lib/sparse/encoding.js"
import { readSafetensors } from "../lib/sparse/masked-lm-gguf.js"
import { startManagedLlama } from "./managed-llama.js"

/** Tokenization that the document model shares with the query side. */
export interface SparseTokenizerInput {
  /** Token IDs of the complete text, including special tokens. */
  readonly tokenize: (text: string) => readonly number[]
  readonly specialTokenIds: ReadonlySet<number>
}

/** Per-token output of the prediction-head transform. JSON cannot carry NaN or infinity. */
const EmbeddingsSchema = Schema.Tuple([
  Schema.Struct({ embedding: Schema.Array(Schema.Array(Schema.Number)) }),
])
/** Matches the parallel slots of the server. */
const CONCURRENT_REQUESTS = 4

/** Serve the document model from a pix-owned llama-server until the caller's scope closes. */
export const startLlamaSparseEncoder = (
  model: string,
  { tokenize, specialTokenIds }: SparseTokenizerInput,
  useCpu: boolean,
) =>
  Effect.gen(function* () {
    const { url, apiKey, device, source } = yield* startManagedLlama(model, useCpu)
    const head = yield* Effect.tryPromise({
      try: async () => {
        const checkpoint = readSafetensors(await readFile(source))
        return {
          embeddings: checkpoint("bert.embeddings.word_embeddings.weight").data,
          bias: checkpoint("cls.predictions.bias").data,
        }
      },
      catch: (cause) =>
        new ModelLoadError({ model, message: "Could not read the Sparse prediction head", cause }),
    })
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)

    const encodeOne = (text: string) =>
      Effect.gen(function* () {
        const tokenIds = yield* Effect.try(() => tokenize(text))
        const [document] = yield* HttpClientRequest.post(`${url}/embeddings`).pipe(
          HttpClientRequest.bearerToken(Redacted.value(apiKey)),
          HttpClientRequest.bodyJson({ content: [tokenIds] }),
          Effect.flatMap(http.execute),
          // Decoding through the JSON codec of the schema takes three times as long.
          Effect.flatMap(({ json }) => json),
          Effect.flatMap(Schema.decodeUnknownEffect(EmbeddingsSchema)),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.timeout("60 seconds"),
        )
        return yield* Effect.try(() =>
          ownTokenWeights(tokenIds, document.embedding, head, specialTokenIds),
        )
      }).pipe(
        Effect.mapError(
          (cause) => new InferenceError({ message: "Sparse document inference failed", cause }),
        ),
      )

    const encode = (texts: readonly string[]) =>
      Effect.forEach(texts, encodeOne, { concurrency: CONCURRENT_REQUESTS })
    return { encode, device }
  }).pipe(Effect.provide(FetchHttpClient.layer))
