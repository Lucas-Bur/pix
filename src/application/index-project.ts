import { Clock, Context, Effect, Layer, Option, Ref, Result } from "effect"

import type { Chunk as DomainChunk, Embedding } from "../domain/chunk.js"
import { denseModelIdentity } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import type { IndexDevices } from "../domain/device.js"
import {
  countNeededParsers,
  type IndexDiagnostic,
  type MissingParser,
} from "../domain/diagnostics.js"
import type { AllEmbedderErrors, AllProcessorErrors, IndexError } from "../domain/errors.js"
import type { IdentifierIndexMaps } from "../domain/identifier-index.js"
import type { Identifier } from "../domain/identifier.js"
import { fitsContract } from "../domain/index-data.js"
import type { FileManifestEntry, IndexContract, StoredChunk } from "../domain/index-data.js"
import type { IndexResponse } from "../domain/index.js"
import { parserOf, type ParserName } from "../domain/parsers.js"
import { Display } from "../domain/ports.js"
import {
  ConfigStore,
  Scanner,
  Chunker,
  Embedder,
  SparseEmbedder,
  IndexStore,
  EmbeddingCache,
  ProjectRegistry,
  ContentExtractor,
  IdentifierExtractor,
  ParserStore,
  type IndexOptions,
  type ChunkEntry,
  type DocumentText,
  type ExtractedText,
  type ScannedFile,
  type IndexSnapshot,
  type IndexStatus,
  type ChunkingOptions,
} from "../domain/ports.js"
import type { ExcludedRepositories } from "../domain/repositories.js"
import { sparseContractsEqual } from "../domain/sparse.js"
import type { SparseVector } from "../domain/sparse.js"
import { chunkCacheKey, decodeChunks, encodeChunks } from "../lib/chunk-cache.js"
import { getExtension } from "../lib/config/extension.js"
import { mergeConfig } from "../lib/config/validation.js"
import { contentHash } from "../lib/content-hash.js"
import { checkDenseSettings } from "../lib/dense-settings.js"
import {
  decodeDense,
  decodeSparse,
  embeddingCacheKey,
  encodeDense,
  encodeSparse,
  sparseEmbeddingCacheKey,
} from "../lib/embedding-cache.js"
import { embedWithinLimit, fileStartText } from "../lib/file-start.js"
import { formatDeviceWarnings } from "../lib/formatting/devices.js"
import { formatDiagnostics, formatMissingParsers } from "../lib/formatting/diagnostics.js"
import { formatBytes } from "../lib/formatting/search-output.js"
import { pathMatcher } from "../lib/path-filter.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { rebuildBm25Index } from "../lib/retrieval/bm25.js"
import {
  buildIdentifierIndex,
  joinFileIdentifiers,
  rebuildIdentifierIndex,
} from "../lib/retrieval/identifier-index.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
import { createTokenAwareChunking } from "../lib/token-count.js"
import { ensureConfig } from "./ensure-config.js"
import type { StatusResult } from "./get-status.js"
import { findMissingParsers } from "./missing-parsers.js"

interface IndexResult {
  readonly success: true
  readonly refresh: "full" | "incremental" | "none"
  readonly status: Omit<StatusResult, "model" | "lastIndex" | "diagnostics" | "devices">
  readonly durationMs: number
  readonly timings?: IndexResponse["timings"]
  readonly cacheHits: number
  readonly cacheMisses: number
  readonly reusedFiles: number
  readonly processedFiles: number
  readonly diagnostics: readonly IndexDiagnostic[]
  /** Parsers that indexed files need. */
  readonly missingParsers: readonly MissingParser[]
  /** Those of `missingParsers` that no file of the previous index needed. */
  readonly newlyMissingParsers: readonly MissingParser[]
  readonly devices: IndexDevices
  readonly excludedRepositories: readonly ExcludedRepositories[]
}

interface FileClassification {
  readonly knownFiles: ScannedFile[]
  readonly unknownFiles: string[]
  readonly largeFiles: { readonly path: string; readonly message: string }[]
}

/** PDFs contain images, so their size says little about the amount of text. */
const MAX_PDF_BYTES = 100 * 1024 ** 2

const isPdf = (file: string): boolean => getExtension(file) === ".pdf"

const classifyFiles = (
  files: readonly ScannedFile[],
  extensionRegistry: Record<string, unknown>,
  skipExtensions: ReadonlySet<string>,
  maxFileBytes: number,
): FileClassification => {
  const knownFiles: ScannedFile[] = []
  const unknownFiles: string[] = []
  const largeFiles: FileClassification["largeFiles"] = []

  for (const file of files) {
    const ext = getExtension(file.path)
    // The registry also has entries for skipped extensions, so it cannot tell them from known ones.
    if (skipExtensions.has(ext)) continue
    if (!extensionRegistry[ext] && !file.isScript) unknownFiles.push(file.path)
    else if (isPdf(file.path) && file.size > Math.max(MAX_PDF_BYTES, maxFileBytes)) {
      largeFiles.push({
        path: file.path,
        message: `${formatBytes(file.size)} exceed the limit of ${formatBytes(MAX_PDF_BYTES)} for PDF files. A higher maxFileBytes in .pix/config.json raises it`,
      })
    } else if (!isPdf(file.path) && file.size > maxFileBytes) {
      largeFiles.push({
        path: file.path,
        message: `${formatBytes(file.size)} exceed the limit of ${formatBytes(maxFileBytes)} (maxFileBytes in .pix/config.json)`,
      })
    } else knownFiles.push(file)
  }

  return { knownFiles, unknownFiles, largeFiles }
}

/** Text to embed, with its hash. */
interface HashedText {
  readonly contentHash: string
  readonly text: string
}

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

interface PreparedFiles {
  readonly chunks: readonly PreparedChunk[]
  /** Names declared in changed files, with positions in `chunks`. */
  readonly identifiers: readonly Identifier[]
  readonly files: readonly FileManifestEntry[]
  /** Starts of all files that have chunks. */
  readonly fileStarts: readonly FileStart[]
  readonly documentTexts: readonly DocumentText[]
  readonly reusedFiles: number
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

const storedChunk = ({ text, ...location }: DomainChunk): StoredChunk => ({
  ...location,
  contentHash: contentHash(text),
})

const sortDiagnostics = (diagnostics: readonly IndexDiagnostic[]): readonly IndexDiagnostic[] =>
  [...diagnostics].sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      (left.startLine ?? Number.POSITIVE_INFINITY) -
        (right.startLine ?? Number.POSITIVE_INFINITY) ||
      left.kind.localeCompare(right.kind) ||
      left.message.localeCompare(right.message),
  )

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

export class IndexProject extends Context.Service<
  IndexProject,
  {
    readonly index: (opts?: IndexOptions) => Effect.Effect<IndexResult, IndexError>
  }
>()("IndexProject") {}

const make = Effect.gen(function* () {
  const configStore = yield* ConfigStore
  const scanner = yield* Scanner
  const chunker = yield* Chunker
  const embedder = yield* Embedder
  const sparseEmbedder = yield* SparseEmbedder
  const indexStore = yield* IndexStore
  const embeddingCache = yield* EmbeddingCache
  const projects = yield* ProjectRegistry
  const d = yield* Display
  const extractor = yield* ContentExtractor
  const identifierExtractor = yield* IdentifierExtractor
  const parserStore = yield* ParserStore

  interface IndexContext {
    readonly eff: ReturnType<typeof mergeConfig>
    readonly config: Config
    readonly knownFiles: ScannedFile[]
    readonly diagnostics: Ref.Ref<readonly IndexDiagnostic[]>
    readonly chunkingOptions: ChunkingOptions
    readonly snapshot: Option.Option<IndexSnapshot>
    readonly contractMatches: boolean
    readonly sparseContractMatches: boolean
    readonly contract: IndexContract
    /** Parser that a file needs and that is not usable. */
    readonly missingParser: (file: string) => ParserName | undefined
    /** Files to read again: without a parser until now, or stopped by a limit. */
    readonly outdatedFiles: ReadonlySet<string>
    readonly start: number
    readonly excludedRepositories: readonly ExcludedRepositories[]
  }

  interface FreshIndex {
    readonly status: IndexStatus
    readonly reusedFiles: number
    readonly start: number
    readonly excludedRepositories: readonly ExcludedRepositories[]
  }

  const missingParsersOf = (diagnostics: readonly IndexDiagnostic[]) =>
    Effect.provideService(findMissingParsers(diagnostics), ParserStore, parserStore)

  /** Devices of the models loaded by this process. */
  const activeDevices: Effect.Effect<IndexDevices> = Effect.gen(function* () {
    const dense = yield* embedder.getDevice
    const sparse = yield* sparseEmbedder.getDevice
    return { ...(dense && { dense }), ...(sparse && { sparse }) }
  })

  /** Keep the recorded device for channels that reused every vector and never loaded a model. */
  const resolveDevices = (snapshot: Option.Option<IndexSnapshot>): Effect.Effect<IndexDevices> =>
    Effect.map(activeDevices, (active) => ({
      ...(Option.isSome(snapshot) && snapshot.value.meta.devices),
      ...active,
    }))

  const prepareIndexContext = (
    opts: IndexOptions,
  ): Effect.Effect<IndexContext | FreshIndex, IndexError> =>
    Effect.gen(function* () {
      const config = yield* ensureConfig(configStore)
      const eff = mergeConfig(opts, config)
      yield* checkDenseSettings(config.embedder, embedder.settingsIdentity)
      const { maxTokens, countTokens } = createTokenAwareChunking(
        eff.chunkTokens,
        embedder,
        sparseEmbedder,
      )
      const extensionRegistry = buildExtensionRegistry(eff.skipExtensions)

      yield* d.updateInteractive("Scanning source files...")
      const scanResult = yield* scanner.scanFiles(eff.ignoredPaths, eff.ignoreGitignore)

      const isSelected = pathMatcher(opts.onlyPaths) ?? (() => true)

      const { knownFiles, unknownFiles, largeFiles } = classifyFiles(
        scanResult.files.filter(({ path }) => isSelected(path)),
        extensionRegistry,
        new Set(eff.skipExtensions),
        config.maxFileBytes,
      )

      const parserFor = (file: string) => {
        const entry = extensionRegistry[getExtension(file)]
        return entry?.grammar ? parserOf(entry.grammar) : entry?.parser
      }
      const usable = yield* parserStore.usable(
        new Set(knownFiles.flatMap(({ path }) => parserFor(path) ?? [])),
      )
      const missingParser = (file: string) => {
        const parser = parserFor(file)
        return parser && !usable.has(parser) ? parser : undefined
      }
      const outdated = (entries: readonly IndexDiagnostic[]) =>
        new Set(
          entries.flatMap(({ file, parser, hitLimit }) =>
            isSelected(file) && ((parser && usable.has(parser)) || (hitLimit && !opts.brief))
              ? [file]
              : [],
          ),
        )

      const start = yield* Clock.currentTimeMillis
      const contract: IndexContract = {
        model: denseModelIdentity(config.embedder),
        dims: config.embedder.llamaServer.dimensions,
        chunkTokens: maxTokens,
        sparseContract: sparseEmbedder.contract,
      }

      const status = yield* indexStore.getFreshStatus((manifest) => {
        if (!fitsContract(manifest, contract)) return false
        const selected = manifest.files.filter(({ file }) => isSelected(file))
        if (selected.length !== knownFiles.length) return false
        const previous = new Map(selected.map((file) => [file.file, file]))
        const outdatedFiles = outdated(manifest.meta.diagnostics)
        return knownFiles.every((file) => {
          const old = outdatedFiles.has(file.path) ? undefined : previous.get(file.path)
          return old?.mtimeMs === file.mtimeMs && old.size === file.size
        })
      })
      if (Option.isSome(status))
        return {
          status: status.value,
          reusedFiles: knownFiles.length,
          start,
          excludedRepositories: scanResult.excludedRepositories,
        }

      // Another writer may have committed since the check. Only reuse data from this snapshot.
      const snapshot = yield* indexStore.loadIndexSnapshot(contract)
      const contractMatches = Option.isSome(snapshot) && fitsContract(snapshot.value, contract)
      const sparseContractMatches =
        Option.isSome(snapshot) &&
        sparseContractsEqual(snapshot.value.sparseContract, sparseEmbedder.contract)
      // A refresh limited by onlyPaths keeps every other file as it was indexed before.
      if (contractMatches) {
        for (const { file, mtimeMs, size } of snapshot.value.files) {
          if (!isSelected(file)) knownFiles.push({ path: file, mtimeMs, size })
        }
      }
      const knownPaths = new Set(knownFiles.map((file) => file.path))
      const previousDiagnostics = Option.match(snapshot, {
        onNone: () => [],
        onSome: (value) =>
          value.meta.diagnostics.filter(
            ({ file }) => knownPaths.has(file) || (contractMatches && !isSelected(file)),
          ),
      })
      const diagnostics = yield* Ref.make<readonly IndexDiagnostic[]>([
        ...previousDiagnostics,
        ...scanResult.skipped
          .filter((s) => !s.reason.startsWith("Ignored by config pattern") && isSelected(s.path))
          .map((s) => ({ kind: "skipped-file" as const, file: s.path, message: s.reason })),
        ...largeFiles.map(({ path, message }) => ({
          kind: "skipped-file" as const,
          file: path,
          message,
        })),
        ...unknownFiles.map((file) => ({
          kind: "skipped-file" as const,
          file,
          message: "unknown extension",
        })),
      ])

      const chunkingOptions: ChunkingOptions = {
        maxTokens,
        overlapLines: config.overlapLines,
        countTokens,
        onDiagnostic: (diagnostic) => Ref.update(diagnostics, (prev) => [...prev, diagnostic]),
      }

      return {
        eff,
        config,
        knownFiles,
        diagnostics,
        chunkingOptions,
        snapshot,
        contractMatches,
        sparseContractMatches,
        contract,
        missingParser,
        outdatedFiles: outdated(previousDiagnostics),
        start,
        excludedRepositories: scanResult.excludedRepositories,
      }
    })

  /** Runs before models are downloaded, so that the user can stop and install parsers first. */
  const announceMissingParsers = ({ knownFiles, missingParser }: IndexContext) => {
    const files = knownFiles.map(({ path }) => ({ parser: missingParser(path) }))
    const notice = formatMissingParsers(countNeededParsers(files))
    return notice ? d.log(notice, "warn") : Effect.void
  }

  /** Leave out parsers that files of the previous index already needed. */
  const newlyMissing = (
    { contractMatches, snapshot }: IndexContext,
    missing: readonly MissingParser[],
  ): readonly MissingParser[] => {
    if (!contractMatches || Option.isNone(snapshot)) return missing
    const known = new Set(snapshot.value.meta.diagnostics.map(({ parser }) => parser))
    return missing.filter(({ parser }) => !known.has(parser))
  }

  /** Split a file, or reuse the boundaries when any project already split the same content. */
  const chunkFileWith = ({
    chunkingOptions,
    contract,
    diagnostics,
    missingParser,
  }: IndexContext): ChunkFile => {
    const { maxTokens, overlapLines } = chunkingOptions
    const { model, sparseContract } = contract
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
          ...chunkingOptions,
          onDiagnostic: (diagnostic) =>
            Effect.andThen(
              Effect.sync(() => reported.push(diagnostic)),
              chunkingOptions.onDiagnostic(diagnostic),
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

  const scanAndChunkFiles = (ctx: IndexContext): Effect.Effect<PreparedFiles, IndexError> =>
    Effect.gen(function* () {
      if (ctx.knownFiles.length === 0)
        return {
          chunks: [],
          identifiers: [],
          files: [],
          fileStarts: [],
          documentTexts: [],
          reusedFiles: 0,
        }

      yield* d.updateInteractive(`Checking and chunking ${ctx.knownFiles.length} files...`)
      const reusable =
        ctx.contractMatches && Option.isSome(ctx.snapshot)
          ? ctx.snapshot.value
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
      const chunkFile = chunkFileWith(ctx)
      const secretPatterns = ctx.config.secretPatterns.map((pattern) => new RegExp(pattern))
      const prepared = yield* Effect.forEach(
        [...ctx.knownFiles].sort((left, right) => left.path.localeCompare(right.path)),
        (file) =>
          prepareFile({
            file,
            previous: ctx.outdatedFiles.has(file.path) ? undefined : previousFiles.get(file.path),
            previousEntries: previousEntries.get(file.path) ?? [],
            previousStart: previousStarts.get(file.path),
            previousText: previousTexts.get(file.path),
            extractor,
            identifierExtractor,
            chunkFile,
            diagnostics: ctx.diagnostics,
            secretPatterns,
          }),
        { concurrency: ctx.eff.concurrency },
      )
      for (const { kind, file, startLine } of yield* Ref.get(ctx.diagnostics)) {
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
      }
    })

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

  /** Compute all missing vectors, then replace the index in one short transaction. */
  const embedAndPersistChunks = (
    ctx: IndexContext,
    { chunks, files, fileStarts, documentTexts }: PreparedFiles,
    identifierIndex: IdentifierIndexMaps,
    retainedIndexes: ReadonlyMap<number, number>,
    diagnostics: readonly IndexDiagnostic[],
  ) =>
    Effect.gen(function* () {
      const { contract } = ctx
      const { model, dims, sparseContract } = contract
      const dense: VectorChannel<Embedding> = {
        label: "Dense",
        batchSize: ctx.eff.batchSize,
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
        batchSize: ctx.config.sparseEmbedder.batchSize,
        keyOf: (hash) => sparseEmbeddingCacheKey(hash, sparseContract),
        embed: sparseEmbedder.batch,
        encode: encodeSparse,
        decode: decodeSparse,
        known: new Map(),
      }
      if (Option.isSome(ctx.snapshot)) {
        const { entries, fileVectors, meta } = ctx.snapshot.value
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
          if (ctx.sparseContractMatches) sparse.known.set(sparse.keyOf(hash), sparseVector)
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
      const bm25Index = rebuildBm25Index(
        Option.match(ctx.snapshot, { onNone: () => null, onSome: (value) => value.bm25Index }),
        retainedIndexes,
        chunks.flatMap((chunk, index) => ("text" in chunk ? [{ index, text: chunk.text }] : [])),
        chunks.length,
      )
      const sparseIdf =
        ctx.sparseContractMatches && Option.isSome(ctx.snapshot)
          ? ctx.snapshot.value.sparseIdf
          : yield* d.spinner("Loading Sparse term weights...", sparseEmbedder.loadIdf)

      return yield* d.progress(
        {
          message: `Preparing ${chunks.length} chunks...`,
          max: Math.max(1, missingDense.size + missingSparse.size),
          stopMessage: "SQLite index saved",
        },
        Effect.gen(function* () {
          const [denseBatchMs, sparseBatchMs] = yield* Effect.all(
            [embedMissing(dense, missingDense), embedMissing(sparse, missingSparse)],
            { concurrency: 2 },
          )
          yield* d.updateInteractive(`Writing ${chunks.length} chunks to SQLite...`)
          const devices = yield* resolveDevices(ctx.snapshot)
          const stats = yield* indexStore.persistIndex({
            ...contract,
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
            documentTexts,
            identifierIndex,
            bm25Index,
            importNames: buildImportNameIndex(files),
            files,
            sparseIdf,
            diagnostics,
            devices,
          })
          return {
            stats,
            devices,
            cacheHits: denseTexts.length - missingDense.size,
            cacheMisses: missingDense.size,
            denseBatchMs,
            sparseBatchMs,
          }
        }),
      )
    })

  const freshIndexResult = (
    { status, reusedFiles, start, excludedRepositories }: FreshIndex,
    brief: boolean,
  ): Effect.Effect<IndexResult, IndexError> =>
    Effect.gen(function* () {
      const missingParsers = yield* missingParsersOf(status.diagnostics)
      if (!brief) {
        yield* d.log(
          `Index already fresh (${status.files} files, ${status.chunks} chunks)`,
          "success",
        )
        const notice = formatMissingParsers(missingParsers)
        if (notice) yield* d.log(notice, "warn")
      }
      return {
        success: true as const,
        refresh: "none",
        status: {
          chunks: status.chunks,
          files: status.files,
          totalLines: status.totalLines,
          byteSize: status.byteSize,
          validationErrors: status.validationErrors,
        },
        durationMs: (yield* Clock.currentTimeMillis) - start,
        cacheHits: 0,
        cacheMisses: 0,
        reusedFiles,
        processedFiles: 0,
        diagnostics: status.diagnostics,
        missingParsers,
        newlyMissingParsers: [],
        devices: status.devices,
        excludedRepositories,
      }
    })

  const index = (opts: IndexOptions = {}): Effect.Effect<IndexResult, IndexError> =>
    Effect.gen(function* () {
      const brief = opts.brief === true
      const scanned = yield* d.spinner(
        "Checking source files...",
        Effect.gen(function* () {
          const ctx = yield* prepareIndexContext(opts)
          if ("status" in ctx) return ctx
          if (!ctx.contractMatches) yield* announceMissingParsers(ctx)
          const setupStart = yield* Clock.currentTimeMillis
          if (embedder.prepare && ctx.knownFiles.length > 0) {
            yield* d.updateInteractive(`Starting Dense backend · ${embedder.limits.model}...`)
            yield* embedder.prepare
          }
          const backendSetupMs = (yield* Clock.currentTimeMillis) - setupStart
          const prepared = yield* scanAndChunkFiles(ctx)
          const retainedIndexes = new Map(
            prepared.chunks.flatMap((chunk, index) =>
              "entry" in chunk ? [[chunk.entry.index, index] as const] : [],
            ),
          )
          const identifierIndex = rebuildIdentifierIndex(
            Option.match(ctx.snapshot, {
              onNone: () => null,
              onSome: (value) => value.identifierIndex,
            }),
            retainedIndexes,
            buildIdentifierIndex(prepared.identifiers),
          )
          return { ctx, prepared, backendSetupMs, identifierIndex, retainedIndexes }
        }),
      )
      if ("status" in scanned) return yield* freshIndexResult(scanned, brief)
      const { ctx, prepared, backendSetupMs, identifierIndex, retainedIndexes } = scanned
      const preparedAt = yield* Clock.currentTimeMillis
      const diagnostics = sortDiagnostics(yield* Ref.get(ctx.diagnostics))
      const missingParsers = yield* missingParsersOf(diagnostics)
      const { stats, devices, cacheHits, cacheMisses, denseBatchMs, sparseBatchMs } =
        yield* embedAndPersistChunks(ctx, prepared, identifierIndex, retainedIndexes, diagnostics)
      const end = yield* Clock.currentTimeMillis
      const timings = {
        backendSetupMs,
        preparationMs: preparedAt - ctx.start - backendSetupMs,
        embeddingAndWriteMs: end - preparedAt,
        denseBatchMs,
        sparseBatchMs,
      }
      const { reusedFiles } = prepared
      const processedFiles = prepared.files.length - reusedFiles
      const seconds = (ms: number, digits = 2) => `${(ms / 1000).toFixed(digits)}s`
      if (!brief) {
        yield* d.log(
          `Prepare files ${seconds(timings.preparationMs)}${embedder.prepare ? ` · Dense startup ${seconds(backendSetupMs)}` : ""}`,
          "info",
        )
        yield* d.log(
          `Embed and save ${seconds(timings.embeddingAndWriteMs)} total · Dense batches ${seconds(denseBatchMs)} · Sparse batches ${seconds(sparseBatchMs)}`,
          "info",
        )
        yield* displayDiagnostics(d, diagnostics, ctx.contractMatches ? missingParsers : [])
      }
      const activity = ctx.contractMatches
        ? `Refreshed ${processedFiles} file(s), reused ${reusedFiles}`
        : `Indexed ${stats.chunks} chunks from ${stats.files} files`
      yield* d.log(`${activity} in ${seconds(end - ctx.start, 1)}`, "success")
      if (!brief)
        yield* d.log(`Embeddings: ${cacheMisses} computed, ${cacheHits} cache hit(s)`, "info")
      yield* Effect.forEach(formatDeviceWarnings(yield* activeDevices), (warning) =>
        d.log(warning, "warn"),
      )

      return {
        success: true as const,
        refresh: ctx.contractMatches ? ("incremental" as const) : ("full" as const),
        status: { ...stats, validationErrors: [] },
        durationMs: end - ctx.start,
        timings,
        cacheHits,
        cacheMisses,
        reusedFiles,
        processedFiles,
        diagnostics,
        missingParsers,
        newlyMissingParsers: newlyMissing(ctx, missingParsers),
        devices,
        excludedRepositories: ctx.excludedRepositories,
      }
    }).pipe(Effect.tap(projects.register))

  return { index } as const
})

export const IndexProjectLive = Layer.effect(IndexProject, make)

const displayDiagnostics = (
  d: typeof Display.Service,
  diagnostics: readonly IndexDiagnostic[],
  missingParsers: readonly MissingParser[],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { withoutParser, title, lines } = formatDiagnostics(diagnostics)
    if (withoutParser > 0)
      yield* d.log(
        `Used line-based chunking for ${withoutParser} files without an AST parser.`,
        "info",
      )
    const missing = formatMissingParsers(missingParsers)
    if (missing) yield* d.log(missing, "warn")
    if (lines.length > 0) yield* d.note(lines.join("\n"), title)
  })
