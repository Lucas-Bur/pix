import { Effect, Option } from "effect"

import type { Config } from "../../domain/config.js"
import { StoreError } from "../../domain/errors.js"
import { fitsContract, type IndexContract } from "../../domain/index-data.js"
import type { BaseIndex, BaseIndexes } from "./base-index.js"
import type { IndexReader } from "./reader.js"
import type { IndexMetaRow } from "./schema.js"
import { asStoreError } from "./store-error.js"

/**
 * Reads of the data that an index shares with its base. Everything else, such as files, file
 * vectors, and retrieval indexes, is always complete in the database of the index itself. The
 * exception is `selectDocumentText`: the store reads its own text first and then that of the base,
 * so that its own text stays readable without the base.
 */
type SharedReads = Pick<
  IndexReader,
  | "selectChunks"
  | "selectChunkMetadata"
  | "selectFileChunks"
  | "selectSparseTerms"
  | "selectSparseIdf"
  | "selectSparseWeights"
  | "selectDocumentTexts"
  | "exactDenseSearch"
  | "sparseSearch"
>

/** An index together with its base, if it has one. */
interface CompleteIndex {
  /** Returns rows and ranked matches of both parts, with the ordinals of this index. */
  readonly reader: SharedReads
  readonly base: BaseIndex | undefined
}

/** Quantized search needs all vectors in one table, so it does not work with a base. */
export const isQuantizedOnly = (config: Config): boolean =>
  config.vectorSearch.mode === "turboquant"

const byOrdinal = (left: { readonly ordinal: number }, right: { readonly ordinal: number }) =>
  left.ordinal - right.ordinal

/** Order of the ranking, best score first. */
const byScore =
  <T extends { readonly ordinal: number }>(score: (match: T) => number) =>
  (left: T, right: T): number =>
    score(right) - score(left) || byOrdinal(left, right)

/**
 * Read from the index and its base. `ordinals` maps ordinals in the base to those of the index.
 * Chunks of the base that are not in it are hidden.
 */
const mergeReads = (
  own: IndexReader,
  base: IndexReader,
  ordinals: ReadonlyMap<number, number>,
): SharedReads => {
  /** Move rows of the base to their place in this index and drop hidden ones. */
  const fromBase = <K extends string, T extends Readonly<Record<K, number>>>(
    rows: readonly T[],
    key: K,
  ): readonly T[] =>
    rows.flatMap((row) => {
      const ordinal = ordinals.get(row[key])
      return ordinal === undefined ? [] : [Object.assign({}, row, { [key]: ordinal })]
    })

  return {
    selectChunks: () =>
      Effect.gen(function* () {
        const rows = yield* own.selectChunks(undefined)
        const inherited = yield* base.selectChunks(undefined)
        return [...rows, ...fromBase(inherited, "ordinal")].sort(byOrdinal)
      }),
    selectChunkMetadata: () =>
      Effect.gen(function* () {
        const rows = yield* own.selectChunkMetadata(undefined)
        const inherited = yield* base.selectChunkMetadata(undefined)
        return [...rows, ...fromBase(inherited, "ordinal")].sort(byOrdinal)
      }),
    selectFileChunks: (file) =>
      Effect.gen(function* () {
        const rows = yield* own.selectFileChunks(file)
        return [...rows, ...fromBase(yield* base.selectFileChunks(file), "ordinal")]
      }),
    selectSparseTerms: () =>
      Effect.gen(function* () {
        const rows = yield* own.selectSparseTerms(undefined)
        return [...rows, ...fromBase(yield* base.selectSparseTerms(undefined), "chunkOrdinal")]
      }),
    // An index with a base does not repeat the weights, which are the same for both.
    selectSparseIdf: base.selectSparseIdf,
    selectSparseWeights: base.selectSparseWeights,
    /** Texts of the index come last, because they replace those of its base. */
    selectDocumentTexts: () =>
      Effect.gen(function* () {
        const inherited = yield* base.selectDocumentTexts(undefined)
        return [...inherited, ...(yield* own.selectDocumentTexts(undefined))]
      }),
    // Scores of both parts are comparable, because they share a contract.
    exactDenseSearch: (request) =>
      Effect.gen(function* () {
        const matches = yield* own.exactDenseSearch(request)
        const inherited = yield* base.exactDenseSearch(request)
        // Distances that differ can have the same score. Then the ordinal decides.
        return [...matches, ...fromBase(inherited, "ordinal")].sort(
          byScore(({ distance }) => 1 - distance),
        )
      }),
    sparseSearch: (weights) =>
      Effect.gen(function* () {
        const matches = yield* own.sparseSearch(weights)
        const inherited = yield* base.sparseSearch(weights)
        return [...matches, ...fromBase(inherited, "ordinal")].sort(byScore(({ score }) => score))
      }),
  }
}

/**
 * Knows which base the index of this process uses. This is the only place that keeps it between two
 * calls: `BaseIndexes` opens base files, but does not know which one the index refers to.
 */
export const makeOverlay = (own: IndexReader, bases: BaseIndexes) => {
  /** Base for the next commit: the one of the current index, or a new one before the first index. */
  let currentBase: BaseIndex | undefined
  let cached: { readonly key: string; readonly index: CompleteIndex } | undefined

  /** Read the index that `meta` describes. Its base becomes the one for the next commit. */
  const open = (meta: IndexMetaRow): Effect.Effect<CompleteIndex, StoreError> =>
    Effect.gen(function* () {
      const ref = yield* own.selectBaseRef(undefined)
      if (Option.isNone(ref)) {
        currentBase = undefined
        return { reader: own, base: undefined }
      }
      const key = `${ref.value.baseId}:${meta.lastIndex}`
      if (cached?.key === key) return cached.index
      const base = yield* bases.open(ref.value.baseId)
      if (Option.isNone(base)) {
        return yield* new StoreError({
          message: "The base index of this worktree is missing. Re-index to fix.",
        })
      }
      const rows = yield* own.selectBaseChunks(undefined)
      const ordinals = new Map(rows.map((row) => [row.baseOrdinal, row.ordinal]))
      const index = {
        reader: mergeReads(own, base.value.reader, ordinals),
        base: base.value,
      }
      currentBase = base.value
      cached = { key, index }
      return index
    }).pipe(Effect.mapError(asStoreError("read base index")))

  /** Set the base for the next commit before an index refers to it, or remove it. */
  const setBase = (base: BaseIndex | undefined): void => {
    currentBase = base
  }

  /** The base that a commit with these settings can refer to. */
  const baseFor = (contract: IndexContract, config: Config): BaseIndex | undefined =>
    currentBase && !isQuantizedOnly(config) && fitsContract(currentBase, contract)
      ? currentBase
      : undefined

  return { open, setBase, baseFor } as const
}
