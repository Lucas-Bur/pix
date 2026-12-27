import { Effect, Option, Ref, Result } from "effect"

import type { Chunk as DomainChunk } from "../domain/chunk.js"
import type { Config } from "../domain/config.js"
import type { IndexDiagnostic } from "../domain/diagnostics.js"
import type { AllEmbedderErrors, AllProcessorErrors, IndexError } from "../domain/errors.js"
import type { Identifier } from "../domain/identifier.js"
import { fitsContract } from "../domain/index-data.js"
import type { FileManifestEntry, IndexContract, StoredChunk } from "../domain/index-data.js"
import type { ParserName } from "../domain/parsers.js"
import {
  Chunker,
  ContentExtractor,
  Display,
  EmbeddingCache,
  IdentifierExtractor,
  type ChunkEntry,
  type ChunkingOptions,
  type DocumentText,
  type ExtractedText,
  type IndexSnapshot,
  type ScannedFile,
} from "../domain/ports.js"
import { chunkCacheKey, decodeChunks, encodeChunks } from "../lib/chunk-cache.js"
import { contentHash } from "../lib/content-hash.js"
import { fileStartText } from "../lib/file-start.js"
import { isPdf } from "../lib/indexable-files.js"
import { joinFileIdentifiers } from "../lib/retrieval/identifier-index.js"

/** Chunk of a new or changed file. */
interface ChangedChunk {
  readonly stored: StoredChunk
  readonly text: string
}

/** Start of a file. An unchanged file has no text, because its vector is known. */
interface FileStart {
  readonly file: string
  readonly contentHash: string
  readonly text?: string
}

/** Chunk to store, either changed or taken over from the previous index. */
type PreparedChunk = ChangedChunk | { readonly stored: StoredChunk; readonly entry: ChunkEntry }

/** Files of one run and what decides how to prepare them. */
export interface PreparationInput {
  readonly knownFiles: readonly ScannedFile[]
  /** Previous index. Its files are only reused when it fits the contract. */
  readonly snapshot: Option.Option<IndexSnapshot>
  readonly contract: IndexContract
  /** Files to read again: without a parser until now, or stopped by a limit. */
  readonly outdatedFiles: ReadonlySet<string>
  /** Parser that a file needs and that is not usable. */
  readonly missingParser: (file: string) => ParserName | undefined
  /** Diagnostics from the previous index and the scan. */
  readonly knownDiagnostics: readonly IndexDiagnostic[]
  readonly countTokens: ChunkingOptions["countTokens"]
  readonly config: Pick<Config, "overlapLines" | "secretPatterns">
  /** Number of files prepared at the same time. */
  readonly concurrency: number
}

/** Files and chunks in the order in which the index stores them. */
export interface PreparedFiles {
  readonly chunks: readonly PreparedChunk[]
  /** Names declared in changed files, with positions in `chunks`. */
  readonly identifiers: readonly Identifier[]
  readonly files: readonly FileManifestEntry[]
  /** Starts of all files that have chunks. */
  readonly fileStarts: readonly FileStart[]
  readonly documentTexts: readonly DocumentText[]
  readonly reusedFiles: number
  /** The known diagnostics, without outdated ones of changed files and with the new ones. */
  readonly diagnostics: readonly IndexDiagnostic[]
}

const storedChunk = ({ text, ...location }: DomainChunk): StoredChunk => ({
  ...location,
  contentHash: contentHash(text),
})

/** Result of classifying and optionally processing one scanned source file. */
interface PreparedFileResult {
  readonly chunks: readonly PreparedChunk[]
  /** Names declared in a changed file, with positions in `chunks`. A reused file has none here. */
  readonly identifiers: readonly Identifier[]
  readonly manifest: FileManifestEntry | null
  /** Missing for a file without chunks. */
  readonly start?: FileStart | undefined
  /** Complete text. An unchanged file only has one when it is a PDF. */
  readonly text?: string | undefined
  readonly reused: boolean
}

/** Dependencies and prior state needed to prepare one scanned file. */
interface PrepareFileInput {
  readonly file: ScannedFile
  readonly previous: FileManifestEntry | undefined
  readonly previousEntries: readonly ChunkEntry[]
  readonly previousStart: FileStart | undefined
  /** Text of a PDF at the last refresh. */
  readonly previousText: string | undefined
  readonly extractor: typeof ContentExtractor.Service
  readonly identifierExtractor: typeof IdentifierExtractor.Service
  readonly chunkFile: ChunkFile
  readonly diagnostics: Ref.Ref<readonly IndexDiagnostic[]>
  readonly secretPatterns: readonly RegExp[]
}

/** Split one file whose text and content hash are already known. */
type ChunkFile = (
  text: string,
  file: string,
  fileHash: string,
) => Effect.Effect<readonly DomainChunk[], AllProcessorErrors | AllEmbedderErrors>

const retainedFile = (
  file: ScannedFile,
  previous: FileManifestEntry,
  entries: readonly ChunkEntry[],
  start: FileStart | undefined,
  text: string | undefined,
): PreparedFileResult => ({
  start,
  text,
  manifest: { ...previous, mtimeMs: file.mtimeMs, size: file.size },
  reused: true,
  identifiers: [],
  chunks: entries.map((entry) => {
    const { index: _index, vector: _vector, sparseVector: _sparseVector, ...stored } = entry
    return { stored, entry }
  }),
})

/** Start of a changed file, or `undefined` when it has no chunks. */
const changedStart = (file: string, chunks: readonly DomainChunk[]): FileStart | undefined => {
  if (chunks.length === 0) return undefined
  const text = fileStartText(file, chunks)
  return { file, contentHash: contentHash(text), text }
}

/** Line of the first match, or `undefined` when no pattern matches. */
const findSecretLine = (text: string, patterns: readonly RegExp[]): number | undefined => {
  for (const pattern of patterns) {
    const index = text.search(pattern)
    if (index !== -1) return text.slice(0, index).split("\n").length
  }
  return undefined
}

const fileWithoutChunks = (manifest: FileManifestEntry | null): PreparedFileResult => ({
  manifest,
  reused: false,
  chunks: [],
  identifiers: [],
})

/** Text of a PDF that the previous index has. */
const knownText = (
  previous: FileManifestEntry | undefined,
  text: string | undefined,
): ExtractedText | undefined =>
  previous && text !== undefined ? { text, contentHash: previous.contentHash } : undefined

/** Tell why a file has no text. */
const unreadDiagnostic = (file: string, error: AllProcessorErrors): IndexDiagnostic => ({
  kind: "skipped-file",
  file,
  message: error.message,
  ...(error._tag === "UnreadableFile" && error.parser && { parser: error.parser }),
  ...(error._tag === "UnreadableFile" && error.hitLimit && { hitLimit: true }),
})

const prepareFile = ({
  file,
  previous,
  previousEntries,
  previousStart,
  previousText,
  extractor,
  identifierExtractor,
  chunkFile,
  diagnostics,
  secretPatterns,
}: PrepareFileInput): Effect.Effect<PreparedFileResult, AllProcessorErrors | AllEmbedderErrors> =>
  Effect.gen(function* () {
    if (previous && previous.mtimeMs === file.mtimeMs && previous.size === file.size) {
      return retainedFile(file, previous, previousEntries, previousStart, previousText)
    }
    const manifest = {
      file: file.path,
      mtimeMs: file.mtimeMs,
      size: file.size,
      module: { imports: [] },
    }
    const forgetFile = (entries: readonly IndexDiagnostic[]) =>
      entries.filter((entry) => entry.file !== file.path)
    const result = yield* Effect.result(
      extractor.extract(file.path, knownText(previous, previousText)),
    )
    if (Result.isFailure(result)) {
      yield* Ref.update(diagnostics, (entries) => [
        ...forgetFile(entries),
        unreadDiagnostic(file.path, result.failure),
      ])
      // Without an entry, every query would try to read the file again.
      const isPermanent = result.failure._tag === "UnreadableFile"
      return fileWithoutChunks(isPermanent ? { ...manifest, contentHash: "" } : null)
    }
    const { text, contentHash: fileHash } = result.success
    // A base index comes from another checkout, whose settings may have let this file through.
    const secretLine = findSecretLine(text, secretPatterns)
    if (secretLine !== undefined) {
      yield* Ref.update(diagnostics, (entries) => [
        ...forgetFile(entries),
        {
          kind: "skipped-secret" as const,
          file: file.path,
          message: "The file contains a possible secret",
          startLine: secretLine,
        },
      ])
      // The manifest keeps the file known, so later runs do not read it again until it changes.
      return fileWithoutChunks({ ...manifest, contentHash: fileHash })
    }
    if (previous?.contentHash === fileHash)
      return retainedFile(file, previous, previousEntries, previousStart, previousText)
    yield* Ref.update(diagnostics, forgetFile)
    const chunks = yield* chunkFile(text, file.path, fileHash)
    return {
      manifest: {
        ...manifest,
        contentHash: fileHash,
        module: yield* identifierExtractor.extractModule(file.path, text),
      },
      reused: false,
      start: changedStart(file.path, chunks),
      text,
      identifiers: yield* identifierExtractor.extractIdentifiers(file.path, text, chunks),
      chunks: chunks.map((chunk) => ({ stored: storedChunk(chunk), text: chunk.text })),
    }
  })

/**
 * Create the step that turns files into chunks, identifiers, and imports. Unchanged files keep the
 * data of the previous index. Files without text or with a secret become a diagnostic instead of an
 * error. Chunk boundaries come from the shared cache when any project already split the same
 * content.
 */
export const makePrepareFiles = Effect.gen(function* () {
  const chunker = yield* Chunker
  const embeddingCache = yield* EmbeddingCache
  const d = yield* Display
  const extractor = yield* ContentExtractor
  const identifierExtractor = yield* IdentifierExtractor

  /** Split a file, or reuse the boundaries when any project already split the same content. */
  const chunkFileWith = (
    { contract, countTokens, config: { overlapLines }, missingParser }: PreparationInput,
    diagnostics: Ref.Ref<readonly IndexDiagnostic[]>,
  ): ChunkFile => {
    const { model, sparseContract, chunkTokens: maxTokens } = contract
    const settings = JSON.stringify([model, sparseContract, maxTokens, overlapLines])
    return (text, file, fileHash) =>
      Effect.gen(function* () {
        const key = chunkCacheKey(settings, file, fileHash, missingParser(file) !== undefined)
        const bytes = (yield* embeddingCache.load([key])).get(key)
        const cached = bytes ? decodeChunks(bytes, file, text) : null
        if (cached) {
          yield* Ref.update(diagnostics, (entries) => [...entries, ...cached.diagnostics])
          return cached.chunks
        }
        const reported: IndexDiagnostic[] = []
        const chunks = yield* chunker.chunkText(text, file, {
          maxTokens,
          overlapLines,
          countTokens,
          onDiagnostic: (diagnostic) =>
            Effect.andThen(
              Effect.sync(() => reported.push(diagnostic)),
              Ref.update(diagnostics, (entries) => [...entries, diagnostic]),
            ),
        })
        // A parser installed or removed during this run would store the chunks under the wrong key.
        const hadParser = reported.every(({ parser }) => parser === undefined)
        const encoded = encodeChunks({ chunks, diagnostics: reported })
        if (encoded && hadParser === (missingParser(file) === undefined))
          yield* embeddingCache.save([[key, encoded]])
        return chunks
      })
  }

  return (input: PreparationInput): Effect.Effect<PreparedFiles, IndexError> =>
    Effect.gen(function* () {
      const { knownFiles, snapshot, contract, outdatedFiles, knownDiagnostics } = input
      if (knownFiles.length === 0)
        return {
          chunks: [],
          identifiers: [],
          files: [],
          fileStarts: [],
          documentTexts: [],
          reusedFiles: 0,
          diagnostics: knownDiagnostics,
        }

      yield* d.updateInteractive(`Checking and chunking ${knownFiles.length} files...`)
      const reusable =
        Option.isSome(snapshot) && fitsContract(snapshot.value, contract)
          ? snapshot.value
          : { files: [], entries: [], fileVectors: [], documentTexts: [] }
      const previousFiles = new Map(reusable.files.map((file) => [file.file, file]))
      const previousStarts = new Map(
        reusable.fileVectors.map(({ file, contentHash: hash }) => [
          file,
          { file, contentHash: hash },
        ]),
      )
      const previousTexts = new Map(reusable.documentTexts.map(({ file, text }) => [file, text]))
      const previousEntries = new Map<string, ChunkEntry[]>()
      for (const entry of reusable.entries) {
        const known = previousEntries.get(entry.file)
        if (known) known.push(entry)
        else previousEntries.set(entry.file, [entry])
      }
      const diagnostics = yield* Ref.make(knownDiagnostics)
      const chunkFile = chunkFileWith(input, diagnostics)
      const secretPatterns = input.config.secretPatterns.map((pattern) => new RegExp(pattern))
      const prepared = yield* Effect.forEach(
        [...knownFiles].sort((left, right) => left.path.localeCompare(right.path)),
        (file) =>
          prepareFile({
            file,
            previous: outdatedFiles.has(file.path) ? undefined : previousFiles.get(file.path),
            previousEntries: previousEntries.get(file.path) ?? [],
            previousStart: previousStarts.get(file.path),
            previousText: previousTexts.get(file.path),
            extractor,
            identifierExtractor,
            chunkFile,
            diagnostics,
            secretPatterns,
          }),
        { concurrency: input.concurrency },
      )
      const allDiagnostics = yield* Ref.get(diagnostics)
      for (const { kind, file, startLine } of allDiagnostics) {
        if (kind === "skipped-secret")
          yield* d.log(`Skipped ${file}: possible secret on line ${startLine}`, "warn")
      }
      return {
        chunks: prepared.flatMap(({ chunks }) => chunks),
        identifiers: joinFileIdentifiers(prepared),
        files: prepared.flatMap(({ manifest }) => manifest ?? []),
        fileStarts: prepared.flatMap(({ start }) => start ?? []),
        documentTexts: prepared.flatMap(({ manifest, text }) =>
          manifest && text !== undefined && isPdf(manifest.file)
            ? [{ file: manifest.file, text }]
            : [],
        ),
        reusedFiles: prepared.filter(({ reused }) => reused).length,
        diagnostics: allDiagnostics,
      }
    })
})
