import { mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import { Tokenizer } from "@huggingface/tokenizers"
import { Cause, Effect, Layer, Ref, Schema } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { InferenceError, ModelLoadError, TokenLimitError } from "../domain/errors.js"
import { ConfigStore, SparseEmbedder } from "../domain/ports.js"
import {
  SPARSE_CONTRACT,
  SPARSE_DOCUMENT_MODEL,
  SPARSE_MAX_INPUT_TOKENS,
  type SparseTerm,
} from "../domain/sparse.js"
import { modelDirectory } from "../lib/model-directory.js"
import { ensurePinnedFile, verifyFile, type PinnedFile } from "../lib/pinned-file.js"
import { makeRestartable } from "../lib/restartable.js"
import { buildSparseQueryTokenIds } from "../lib/sparse/encoding.js"
import { ConfigStoreLive } from "./config-store.js"

const DOWNLOAD_TIMEOUT_MS = 60_000
const TOKENIZER_HASH = "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854"

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

const queryFilePath = (name: string, hash: string) =>
  join(modelDirectory(), `sparse-${hash.slice(0, 12)}-${name}`)

/** Files of the query model. Pix replaces a missing or damaged one by itself. */
export const sparseQueryFiles = (): readonly PinnedFile[] =>
  [
    { name: "tokenizer.json", hash: TOKENIZER_HASH },
    { name: "idf.json", hash: SPARSE_CONTRACT.idfContentHash },
  ].map(({ name, hash }) => ({ path: queryFilePath(name, hash), hash }))

/** Read a pinned file of the query model and download it when it is missing or damaged. */
const readQueryFile = (name: string, hash: string) =>
  Effect.tryPromise(async (signal) => {
    const file = queryFilePath(name, hash)
    await mkdir(modelDirectory(), { recursive: true })
    // A damaged file would give wrong weights without an error, so it is downloaded again.
    await verifyFile(file, hash, signal).catch(() => {
      // An interrupted check says nothing about the file.
      signal.throwIfAborted()
      return rm(file, { force: true })
    })
    const { tokenizer, tokenizerRevision } = SPARSE_CONTRACT
    await ensurePinnedFile(
      file,
      `https://huggingface.co/${tokenizer}/resolve/${tokenizerRevision}/${name}`,
      hash,
      AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
    )
    return readFile(file, "utf8")
  })

const asModelLoadError = (message: string) => (cause: unknown) => {
  // Effect.tryPromise wraps what was thrown.
  const thrown = Cause.isUnknownError(cause) ? cause.cause : cause
  return new ModelLoadError({
    message: thrown instanceof Error ? `${message}: ${thrown.message}` : message,
    model: SPARSE_CONTRACT.tokenizer,
    cause: thrown,
  })
}

/** Tokenizer that document and query encoding share. */
const loadTokenizer = Effect.gen(function* () {
  const json = yield* readQueryFile("tokenizer.json", TOKENIZER_HASH)
  const settings = yield* Schema.decodeEffect(JsonObject)(json)
  const tokenizer = yield* Effect.try(() => new Tokenizer(settings, {}))
  return {
    /** Token IDs of the complete text, including special tokens. */
    tokenize: (text: string): readonly number[] => tokenizer.encode(text).ids,
    vocabulary: tokenizer.get_vocab(),
    specialTokenIds: new Set(
      [...tokenizer.get_added_tokens_decoder()]
        .filter(([, { special }]) => special)
        .map(([id]) => id),
    ),
  }
}).pipe(Effect.mapError(asModelLoadError("Failed to load the Sparse tokenizer")))

const make = Effect.gen(function* () {
  const { sparseEmbedder: settings } = yield* (yield* ConfigStore).readConfig.pipe(
    Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
  )
  const { get: getTokenizer } = yield* makeRestartable(loadTokenizer)
  const activeDevice = yield* Ref.make<ChannelDevice | undefined>(undefined)
  const encoder = yield* makeRestartable(
    Effect.gen(function* () {
      const { startLlamaSparseEncoder } = yield* Effect.promise(
        () => import("./llama-sparse-encoder.js"),
      )
      const { encode, device } = yield* startLlamaSparseEncoder(
        SPARSE_DOCUMENT_MODEL,
        yield* getTokenizer,
        settings.device === "cpu",
      )
      yield* Ref.set(activeDevice, device)
      return encode
    }),
  )

  const tokenize = (
    text: string,
  ): Effect.Effect<readonly number[], ModelLoadError | InferenceError> =>
    Effect.flatMap(getTokenizer, (tokenizer) =>
      Effect.try({
        try: () => tokenizer.tokenize(text),
        catch: (cause) => new InferenceError({ message: "Sparse tokenization failed", cause }),
      }),
    )
  const countTokens = (text: string) => Effect.map(tokenize(text), (tokenIds) => tokenIds.length)

  return SparseEmbedder.of({
    contract: SPARSE_CONTRACT,
    limits: { model: SPARSE_DOCUMENT_MODEL, maxInputTokens: SPARSE_MAX_INPUT_TOKENS },
    countTokens,
    batch: (texts) =>
      Effect.gen(function* () {
        if (texts.length === 0) return []
        const actualTokens = Math.max(...(yield* Effect.forEach(texts, countTokens)))
        if (actualTokens > SPARSE_MAX_INPUT_TOKENS) {
          return yield* new TokenLimitError({
            message: `Sparse input for "${SPARSE_DOCUMENT_MODEL}" has ${actualTokens} tokens. The maximum is ${SPARSE_MAX_INPUT_TOKENS}.`,
            model: SPARSE_DOCUMENT_MODEL,
            actualTokens,
            limit: SPARSE_MAX_INPUT_TOKENS,
          })
        }
        return yield* encoder.use((encode) => encode(texts))
      }),
    getDevice: Ref.get(activeDevice),
    loadIdf: Effect.gen(function* () {
      const { vocabulary, specialTokenIds } = yield* getTokenizer
      const json = yield* readQueryFile("idf.json", SPARSE_CONTRACT.idfContentHash)
      const idf = new Map(Object.entries(yield* Schema.decodeEffect(JsonObject)(json)))
      const weights: SparseTerm[] = []
      for (const [token, tokenId] of vocabulary) {
        const weight = idf.get(token)
        if (typeof weight === "number" && weight > 0 && !specialTokenIds.has(tokenId))
          weights.push({ tokenId, weight })
      }
      return weights.sort((left, right) => left.tokenId - right.tokenId)
    }).pipe(
      Effect.catchTags({
        UnknownError: (error) => asModelLoadError("Failed to load the Sparse term weights")(error),
        SchemaError: (error) => asModelLoadError("Failed to load the Sparse term weights")(error),
      }),
    ),
    tokenizeQuery: (text) =>
      Effect.gen(function* () {
        const { specialTokenIds } = yield* getTokenizer
        // The model was trained on this many tokens, the last one being a special token.
        const tokenIds = (yield* tokenize(text)).slice(0, SPARSE_MAX_INPUT_TOKENS - 1)
        return {
          tokenIds: buildSparseQueryTokenIds(tokenIds, specialTokenIds),
          contract: SPARSE_CONTRACT,
        }
      }),
  })
})

/** Sparse embedder adapter without its ConfigStore dependency. */
export const SparseEmbedderBase = Layer.effect(SparseEmbedder, make)

/** Llama.cpp adapter for learned sparse document and static-IDF query encoding. */
export const SparseEmbedderLive = Layer.provideMerge(SparseEmbedderBase, ConfigStoreLive)
