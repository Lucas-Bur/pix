import { Clock, Effect, Option } from "effect"

import type { Embedding } from "../domain/chunk.js"
import type { AllEmbedderErrors, IndexError } from "../domain/errors.js"
import type { IndexContract } from "../domain/index-data.js"
import {
  Display,
  Embedder,
  EmbeddingCache,
  SparseEmbedder,
  type IndexSnapshot,
  type PersistIndexInput,
} from "../domain/ports.js"
import { sparseContractsEqual } from "../domain/sparse.js"
import type { SparseVector } from "../domain/sparse.js"
import {
  decodeDense,
  decodeSparse,
  embeddingCacheKey,
  encodeDense,
  encodeSparse,
  sparseEmbeddingCacheKey,
} from "../lib/embedding-cache.js"
import { embedWithinLimit } from "../lib/file-start.js"
import type { PreparedFiles } from "./prepare-files.js"

/** Text to embed, with its hash. */
interface HashedText {
  readonly contentHash: string
  readonly text: string
}

/** One kind of vector: its keys in the shared cache, its encoder, and the vectors known so far. */
interface VectorChannel<V> {
  readonly label: "Dense" | "Sparse"
  readonly batchSize: number
  readonly keyOf: (contentHash: string) => string
  readonly embed: (texts: readonly string[]) => Effect.Effect<readonly V[], AllEmbedderErrors>
  readonly encode: (vector: V) => Uint8Array
  readonly decode: (bytes: Uint8Array) => V | null
  readonly known: Map<string, V>
}

/** What decides which vectors are known and how the others are computed. */
interface EmbeddingInput {
  readonly chunks: PreparedFiles["chunks"]
  readonly fileStarts: PreparedFiles["fileStarts"]
  /** Previous index. Its vectors are reused per model, also when chunks have another size now. */
  readonly snapshot: Option.Option<IndexSnapshot>
  readonly contract: IndexContract
  /** Number of texts per request to each model. */
  readonly batchSizes: { readonly dense: number; readonly sparse: number }
}

/** Vectors that a run needs, after a look into the previous index and the shared cache. */
interface VectorPlan {
  /** Number of vectors to compute. `compute` advances the active progress bar by one for each. */
  readonly missing: number
  /** Dense vectors of changed files that the previous index or the shared cache already has. */
  readonly cacheHits: number
  /** Dense vectors to compute. */
  readonly cacheMisses: number
  /** Compute the missing vectors and join them with the known ones. */
  readonly compute: Effect.Effect<ComputedVectors, IndexError>
}

/** Vectors of all chunks and files, ready for `IndexStore.persistIndex`. */
interface ComputedVectors extends Pick<PersistIndexInput, "chunks" | "fileVectors"> {
  readonly denseBatchMs: number
  readonly sparseBatchMs: number
}

/**
 * Create the step that finds or computes the Dense and Sparse vectors of an index. Computed vectors
 * go to the shared cache after every batch, so an interrupted run does not lose them.
 */
export const makePlanVectors = Effect.gen(function* () {
  const embedder = yield* Embedder
  const sparseEmbedder = yield* SparseEmbedder
  const embeddingCache = yield* EmbeddingCache
  const d = yield* Display

  /** Find out which texts need inference. Vectors of the shared cache become known. */
  const findMissing = <V>(
    { keyOf, decode, known }: VectorChannel<V>,
    texts: readonly HashedText[],
  ): Effect.Effect<ReadonlyMap<string, string>> =>
    Effect.gen(function* () {
      const missing = new Map<string, string>()
      for (const { contentHash: hash, text } of texts) {
        const key = keyOf(hash)
        if (!known.has(key)) missing.set(key, text)
      }
      for (const [key, bytes] of yield* embeddingCache.load([...missing.keys()])) {
        const vector = decode(bytes)
        if (vector === null) continue
        known.set(key, vector)
        missing.delete(key)
      }
      return missing
    })

  /** Compute the missing vectors of one channel. Returns the elapsed milliseconds. */
  const embedMissing = <V>(
    { label, batchSize, embed, encode, known }: VectorChannel<V>,
    missing: ReadonlyMap<string, string>,
  ): Effect.Effect<number, IndexError> =>
    Effect.gen(function* () {
      const start = yield* Clock.currentTimeMillis
      const entries = [...missing]
      yield* d.updateInteractive(`${label} embeddings · 0/${entries.length}`)
      for (let first = 0; first < entries.length; first += batchSize) {
        const group = entries.slice(first, first + batchSize)
        const vectors = yield* embed(group.map(([, text]) => text))
        const computed = group.map(([key], index) => [key, vectors[index]!] as const)
        for (const [key, vector] of computed) known.set(key, vector)
        // Saved per batch, so an interrupted run does not lose what it already computed.
        yield* embeddingCache.save(computed.map(([key, vector]) => [key, encode(vector)] as const))
        yield* d.updateInteractive({
          message: `${label} embeddings · ${first + group.length}/${entries.length}`,
          advanceBy: group.length,
        })
      }
      return (yield* Clock.currentTimeMillis) - start
    })

  return ({
    chunks,
    fileStarts,
    snapshot,
    contract,
    batchSizes,
  }: EmbeddingInput): Effect.Effect<VectorPlan> =>
    Effect.gen(function* () {
      const { model, dims, sparseContract } = contract
      const dense: VectorChannel<Embedding> = {
        label: "Dense",
        batchSize: batchSizes.dense,
        keyOf: (hash) => embeddingCacheKey(hash, model, dims),
        embed: (texts) => embedWithinLimit(embedder, texts),
        encode: ({ vector }) => encodeDense(vector),
        decode: (bytes) => {
          const vector = decodeDense(bytes, dims)
          return vector && { vector, dims }
        },
        known: new Map(),
      }
      const sparse: VectorChannel<SparseVector> = {
        label: "Sparse",
        batchSize: batchSizes.sparse,
        keyOf: (hash) => sparseEmbeddingCacheKey(hash, sparseContract),
        embed: sparseEmbedder.batch,
        encode: encodeSparse,
        decode: decodeSparse,
        known: new Map(),
      }
      if (Option.isSome(snapshot)) {
        const { entries, fileVectors, meta } = snapshot.value
        const sparseContractMatches = sparseContractsEqual(
          snapshot.value.sparseContract,
          sparseContract,
        )
        for (const { contentHash: hash, vector } of fileVectors) {
          dense.known.set(embeddingCacheKey(hash, meta.model, meta.dims), {
            vector,
            dims: meta.dims,
          })
        }
        for (const { contentHash: hash, vector, sparseVector } of entries) {
          dense.known.set(embeddingCacheKey(hash, meta.model, meta.dims), {
            vector,
            dims: meta.dims,
          })
          if (sparseContractMatches) sparse.known.set(sparse.keyOf(hash), sparseVector)
        }
      }
      const changed = chunks.flatMap((chunk): readonly HashedText[] =>
        "text" in chunk ? [{ contentHash: chunk.stored.contentHash, text: chunk.text }] : [],
      )
      const changedStarts = fileStarts.flatMap(
        ({ contentHash: hash, text }): readonly HashedText[] =>
          text === undefined ? [] : [{ contentHash: hash, text }],
      )
      const denseTexts = [...changed, ...changedStarts]
      const missingDense = yield* findMissing(dense, denseTexts)
      const missingSparse = yield* findMissing(sparse, changed)
      return {
        missing: missingDense.size + missingSparse.size,
        cacheHits: denseTexts.length - missingDense.size,
        cacheMisses: missingDense.size,
        compute: Effect.gen(function* () {
          const [denseBatchMs, sparseBatchMs] = yield* Effect.all(
            [embedMissing(dense, missingDense), embedMissing(sparse, missingSparse)],
            { concurrency: 2 },
          )
          return {
            chunks: chunks.map((chunk) => {
              const { stored } = chunk
              if ("entry" in chunk) {
                const { vector, sparseVector } = chunk.entry
                return [stored, { vector, dims }, sparseVector]
              }
              const hash = stored.contentHash
              return [
                stored,
                dense.known.get(dense.keyOf(hash))!,
                sparse.known.get(sparse.keyOf(hash))!,
              ]
            }),
            fileVectors: fileStarts.map(({ file, contentHash: hash }) => ({
              file,
              contentHash: hash,
              vector: dense.known.get(dense.keyOf(hash))!.vector,
            })),
            denseBatchMs,
            sparseBatchMs,
          }
        }),
      }
    })
})
