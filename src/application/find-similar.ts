import { Context, Effect, Layer, Option, Path } from "effect"

import type { Embedding } from "../domain/chunk.js"
import {
  PlaceError,
  type IndexError,
  type NoIndexError,
  type VectorDecodeError,
} from "../domain/errors.js"
import {
  ContentExtractor,
  Embedder,
  IdentifierExtractor,
  IndexStore,
  type ChunkMetadata,
} from "../domain/ports.js"
import type { LineRange } from "../domain/query.js"
import { overlaps, type Place, type SimilarResult } from "../domain/similar.js"
import { StartDirectory } from "../domain/start-directory.js"
import { pathMatcher } from "../lib/path-filter.js"
import { groupByFile } from "../lib/retrieval/group-by-file.js"
import {
  codeStructure,
  createCopyFinder,
  isCode,
  runsWithin,
  type CodeStructure,
} from "../lib/similarity/code-structure.js"
import { IndexProject } from "./index-project.js"

/**
 * Share of equal structure from which a place counts as a copy. Of 41 places with at least this
 * score in five public repositories, 38 were real counterparts. Below, unrelated code begins.
 */
const MIN_COPY_SCORE = 0.6

/** Smaller pieces, such as getters, have the same structure in unrelated code. */
const MIN_RUNS = 20

const CONCURRENT_READS = 16

/** Options of a search for similar places. */
interface SimilarOptions {
  /** Maximum number of places in each list. */
  readonly top: number
  readonly ignorePaths: readonly string[]
  readonly onlyPaths: readonly string[]
}

/** Use case: find copies of a place and places with a similar meaning. */
export class FindSimilar extends Context.Service<
  FindSimilar,
  {
    readonly find: (
      place: Place,
      options: SimilarOptions,
    ) => Effect.Effect<SimilarResult, PlaceError | IndexError | NoIndexError | VectorDecodeError>
  }
>()("FindSimilar") {}

/** Offset of the first character of each line, and the end of the text. */
const lineOffsets = (text: string): readonly number[] => [
  0,
  ...Array.from(text.matchAll(/\n/gu), ({ index }) => index + 1),
  text.length + 1,
]

/** Text of the place in each of its chunks. A chunk never exceeds the token limit of the model. */
const piecesOf = (
  text: string,
  { startLine, endLine }: LineRange,
  chunks: readonly ChunkMetadata[],
): readonly string[] => {
  const offsets = lineOffsets(text)
  const start = offsets[startLine - 1]!
  const end = offsets[endLine]! - 1
  return chunks
    .map((chunk) =>
      text.slice(Math.max(start, chunk.startOffset), Math.min(end, chunk.endOffset)).trim(),
    )
    .filter((piece) => piece !== "")
}

/** Average of the vectors, weighted by the length of their texts. */
const averageEmbedding = (
  embeddings: readonly Embedding[],
  pieces: readonly string[],
): Embedding => {
  const { dims } = embeddings[0]!
  const vector = new Float32Array(dims)
  for (const [index, embedding] of embeddings.entries())
    for (let at = 0; at < dims; at++)
      vector[at] = vector[at]! + embedding.vector[at]! * pieces[index]!.length
  return { vector, dims }
}

/** Lines that the caller named, or all lines of the file. */
const linesOf = ({ path, startLine, endLine }: Place, file: string, text: string) => {
  const lineCount = text.replace(/\n$/u, "").split("\n").length
  const range = { startLine: startLine ?? 1, endLine: endLine ?? startLine ?? lineCount }
  return range.endLine > lineCount
    ? Effect.fail(new PlaceError({ message: `${path} has only ${lineCount} lines`, file }))
    : Effect.succeed(range)
}

const make = Effect.gen(function* () {
  const indexProject = yield* IndexProject
  const store = yield* IndexStore
  const embedder = yield* Embedder
  const extractor = yield* ContentExtractor
  const identifierExtractor = yield* IdentifierExtractor
  const path = yield* Path.Path

  /** Smallest named declaration that has all lines of a range. It can be the range itself. */
  const declarationOf = (file: string, text: string, { startLine, endLine }: LineRange) =>
    // The extractor leaves out a declaration that has exactly the lines of the range.
    identifierExtractor
      .enclosingDeclarations(file, text, [
        { startLine, endLine: endLine > startLine ? endLine - 1 : endLine },
      ])
      .pipe(Effect.map(([found]) => (found ? Option.getOrUndefined(found) : undefined)))

  /** Find the place in the index, and the lines that a single line stands for. */
  const locate = (place: Place, entries: readonly ChunkMetadata[]) =>
    Effect.gen(function* () {
      const root = process.cwd()
      const absolute = path.resolve(yield* StartDirectory, place.path)
      const file = path.relative(root, absolute).replaceAll("\\", "/")
      const chunks = entries.filter((entry) => entry.file === file)
      if (chunks.length === 0) {
        return yield* new PlaceError({
          message: `${place.path} is not in the index of ${root}. Name an indexed file, and see pix status for skipped files`,
          file,
        })
      }
      const text = yield* extractor.extract(file)
      const range = yield* linesOf(place, file, text)
      const within = yield* declarationOf(file, text, range)
      const isLine = place.startLine !== undefined && place.endLine === undefined
      // Outside of declarations, a line stands for its chunk.
      const around = isLine ? (within ?? chunks.find((chunk) => overlaps(chunk, range))) : undefined
      const { startLine, endLine } = around ?? range
      return { file, text, chunks, startLine, endLine, ...(within && { within }) }
    })

  /** Add the declaration that each range is or belongs to. */
  const addDeclarations = <T extends LineRange & { readonly file: string }>(
    results: readonly T[],
  ) =>
    Effect.forEach(results, (result) =>
      Effect.gen(function* () {
        const within = yield* declarationOf(
          result.file,
          yield* extractor.extract(result.file),
          result,
        )
        return { ...result, ...(within && { within }) }
      }).pipe(Effect.orElseSucceed(() => result)),
    )

  /** Compare the structure of the place with all files. Reads each file once. */
  const findCopies = (
    {
      file,
      text,
      startLine,
      endLine,
    }: LineRange & { readonly file: string; readonly text: string },
    files: readonly string[],
    isSelected: (file: string) => boolean,
  ) =>
    Effect.gen(function* () {
      if (!isCode(file)) return { skipped: "not-code" as const, copies: [] }
      const range = { startLine, endLine }
      const searched = runsWithin(codeStructure(file, text), range)
      if (searched.length < MIN_RUNS) return { skipped: "too-short" as const, copies: [] }

      const wanted = new Set(searched)
      const filesWithRun = new Map<number, number>()
      const codeFiles = files.filter(isCode)
      const candidates = new Map<string, CodeStructure>()
      yield* Effect.forEach(
        codeFiles,
        (other) =>
          Effect.gen(function* () {
            const structure = codeStructure(other, yield* extractor.extract(other))
            const shared = structure.runs.filter((run) => wanted.has(run))
            for (const run of new Set(shared))
              filesWithRun.set(run, (filesWithRun.get(run) ?? 0) + 1)
            // Only these can hold a copy, so the other structures need no memory.
            if (shared.length >= (searched.length * MIN_COPY_SCORE) / 2 && isSelected(other))
              candidates.set(other, structure)
            // A file that disappeared since the refresh holds no copy.
          }).pipe(Effect.ignore),
        { concurrency: CONCURRENT_READS, discard: true },
      )
      const find = createCopyFinder(searched, filesWithRun, codeFiles.length)
      const copies = [...candidates].flatMap(([other, structure]) =>
        find(structure, MIN_COPY_SCORE, (match) => other === file && overlaps(match, range)).map(
          (match) => ({ file: other, ...match }),
        ),
      )
      return {
        skipped: undefined,
        copies: copies.sort(
          (left, right) => right.score - left.score || left.file.localeCompare(right.file),
        ),
      }
    })

  const find = (place: Place, { top, ignorePaths, onlyPaths }: SimilarOptions) =>
    Effect.gen(function* () {
      const { refresh, processedFiles, reusedFiles, cacheHits, cacheMisses } =
        yield* indexProject.index({ brief: true })
      const { entries } = yield* store.loadSearchData
      const located = yield* locate(place, entries)
      const { file, text, chunks, startLine, endLine, within } = located

      const isIgnored = pathMatcher(ignorePaths)
      const isOnly = pathMatcher(onlyPaths)
      const isSelected = (other: string) => !isIgnored?.(other) && (isOnly?.(other) ?? true)
      const files = [...new Set(entries.map((entry) => entry.file))]
      const { copies, skipped } = yield* findCopies(located, files, isSelected)

      const pieces = piecesOf(text, located, chunks)
      const byIndex = new Map(entries.map((entry) => [entry.index, entry]))
      const ranked =
        pieces.length === 0
          ? []
          : yield* store.searchDense(averageEmbedding(yield* embedder.batch(pieces), pieces))
      const known = [{ file, startLine, endLine }, ...copies]
      const related = ranked.flatMap(({ chunkIndex, score }) => {
        const entry = byIndex.get(chunkIndex)
        if (!entry || !isSelected(entry.file)) return []
        if (known.some((other) => other.file === entry.file && overlaps(other, entry))) return []
        return [{ file: entry.file, startLine: entry.startLine, endLine: entry.endLine, score }]
      })

      return {
        root: process.cwd(),
        place: { file, startLine, endLine, ...(within && { within }) },
        indexRefresh: { kind: refresh, processedFiles, reusedFiles, cacheHits, cacheMisses },
        copies: yield* addDeclarations(copies.slice(0, top)),
        copyCount: copies.length,
        ...(skipped && { copiesSkipped: skipped }),
        related: yield* addDeclarations(groupByFile(related, top)),
      }
    })

  return { find } as const
})

export const FindSimilarLive = Layer.effect(FindSimilar, make)
