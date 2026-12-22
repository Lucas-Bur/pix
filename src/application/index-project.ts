import { Clock, Context, Effect, Layer, Option, Ref, Stream } from "effect"

import type { Chunk as DomainChunk, Embedding } from "../domain/chunk.js"
import { denseModelIdentity } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import type { IndexDevices } from "../domain/device.js"
import type { IndexDiagnostic } from "../domain/diagnostics.js"
import type { EmbeddingDtype } from "../domain/dtype.js"
import type { AllEmbedderErrors, AllProcessorErrors, IndexError } from "../domain/errors.js"
import type { IdentifierIndexMaps } from "../domain/identifier-index.js"
import type { Identifier } from "../domain/identifier.js"
import type { FileManifestEntry, StoredChunk } from "../domain/index-data.js"
import type { IndexResponse } from "../domain/index.js"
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
  ModelRegistry,
  type IndexOptions,
  type ScannedFile,
  type IndexSnapshot,
  type IndexManifest,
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
import { checkDenseSettings } from "../lib/embedder/resolve.js"
import {
  decodeDense,
  decodeSparse,
  embeddingCacheKey,
  encodeDense,
  encodeSparse,
  sparseEmbeddingCacheKey,
} from "../lib/embedding-cache.js"
import { formatDeviceWarnings } from "../lib/formatting/devices.js"
import { formatDiagnostics } from "../lib/formatting/diagnostics.js"
import { formatBytes } from "../lib/formatting/search-output.js"
import { pathMatcher } from "../lib/path-filter.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { rebuildBm25Index } from "../lib/retrieval/bm25.js"
import { buildIdentifierIndex, rebuildIdentifierIndex } from "../lib/retrieval/identifier-index.js"
import { createTokenAwareChunking } from "../lib/token-count.js"
import { ensureConfig } from "./ensure-config.js"
import type { StatusResult } from "./get-status.js"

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
  readonly devices: IndexDevices
  readonly excludedRepositories: readonly ExcludedRepositories[]
}

interface FileClassification {
  readonly knownFiles: ScannedFile[]
  readonly skippedFiles: string[]
  readonly unknownFiles: string[]
  readonly unknownExtensions: Set<string>
  readonly largeFiles: ScannedFile[]
}

const classifyFiles = (
  files: readonly ScannedFile[],
  extensionRegistry: Record<string, unknown>,
  skipExtensions: ReadonlySet<string>,
  maxFileBytes: number,
): FileClassification => {
  const knownFiles: ScannedFile[] = []
  const skippedFiles: string[] = []
  const unknownFiles: string[] = []
  const unknownExtensions = new Set<string>()
  const largeFiles: ScannedFile[] = []

  for (const file of files) {
    const ext = getExtension(file.path)
    // buildExtensionRegistry materializes skipped extensions as entries
    // (with a fail-fast processor). A presence check on the registry is
    // therefore no longer enough to distinguish "known to pix" from
    // "user explicitly skipped". Filter the skip set first.
    if (skipExtensions.has(ext)) {
      skippedFiles.push(file.path)
      continue
    }
    const entry = extensionRegistry[ext]
    if (!entry && !file.isScript) {
      unknownExtensions.add(ext)
      unknownFiles.push(file.path)
    } else if (file.size > maxFileBytes) {
      largeFiles.push(file)
    } else {
      knownFiles.push(file)
    }
  }

  return { knownFiles, skippedFiles, unknownFiles, unknownExtensions, largeFiles }
}

interface Phase1Result {
  readonly chunks: PreparedChunk[]
  readonly totalChunks: number
  readonly files: FileManifestEntry[]
  readonly reusedFiles: number
  readonly processedFiles: number
}

interface PreparedChunk {
  readonly stored: StoredChunk
  readonly text: string | null
  readonly embedding: Embedding | null
  readonly sparseVector: SparseVector | null
  readonly oldIndex: number | null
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
  readonly manifest: FileManifestEntry | null
  readonly reused: boolean
}

const batchPreparedChunks = (
  chunks: readonly PreparedChunk[],
  maxBatchSize: number,
): readonly (readonly PreparedChunk[])[] => {
  const batches: PreparedChunk[][] = []
  let current: PreparedChunk[] = []

  const flush = () => {
    if (current.length === 0) return
    batches.push(current)
    current = []
  }

  for (const chunk of chunks) {
    if (current.length >= maxBatchSize) flush()
    current.push(chunk)
  }
  flush()
  return batches
}

/** Dependencies and prior state needed to prepare one scanned file. */
interface PrepareFileInput {
  readonly file: ScannedFile
  readonly previous: FileManifestEntry | undefined
  readonly previousEntries: IndexSnapshot["entries"]
  readonly contractMatches: boolean
  readonly retainedDtype: EmbeddingDtype
  readonly extractor: typeof ContentExtractor.Service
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
  entries: IndexSnapshot["entries"],
  dtype: EmbeddingDtype,
): PreparedFileResult => ({
  manifest: { ...previous, mtimeMs: file.mtimeMs, size: file.size },
  reused: true,
  chunks: entries.map(({ index, vector, sparseVector, ...stored }) => ({
    stored,
    text: null,
    embedding: { vector, dims: vector.length, dtype },
    sparseVector: sparseVector,
    oldIndex: index,
  })),
})

/** Line of the first match, or `undefined` when no pattern matches. */
const findSecretLine = (text: string, patterns: readonly RegExp[]): number | undefined => {
  for (const pattern of patterns) {
    const index = text.search(pattern)
    if (index !== -1) return text.slice(0, index).split("\n").length
  }
  return undefined
}

const prepareFile = ({
  file,
  previous,
  previousEntries,
  contractMatches,
  retainedDtype,
  extractor,
  chunkFile,
  diagnostics,
  secretPatterns,
}: PrepareFileInput): Effect.Effect<PreparedFileResult, AllProcessorErrors | AllEmbedderErrors> =>
  Effect.gen(function* () {
    if (
      previous &&
      contractMatches &&
      previous.mtimeMs === file.mtimeMs &&
      previous.size === file.size
    ) {
      return retainedFile(file, previous, previousEntries, retainedDtype)
    }
    const result = yield* extractor.extract(file.path).pipe(
      Effect.map((text) => Option.some(text)),
      Effect.catch((error) =>
        Ref.update(diagnostics, (entries) => [
          ...entries.filter((entry) => entry.file !== file.path),
          {
            kind: "skipped-file",
            file: file.path,
            message: error.message,
          } satisfies IndexDiagnostic,
        ]).pipe(Effect.as(Option.none<string>())),
      ),
    )
    if (Option.isNone(result)) return { chunks: [], manifest: null, reused: false }
    const fileHash = contentHash(result.value)
    if (previous && contractMatches && previous.contentHash === fileHash) {
      return retainedFile(file, previous, previousEntries, retainedDtype)
    }
    yield* Ref.update(diagnostics, (entries) => entries.filter((entry) => entry.file !== file.path))
    const manifest = {
      file: file.path,
      mtimeMs: file.mtimeMs,
      size: file.size,
      contentHash: fileHash,
    }
    const secretLine = findSecretLine(result.value, secretPatterns)
    if (secretLine !== undefined) {
      yield* Ref.update(diagnostics, (entries) => [
        ...entries,
        {
          kind: "skipped-secret" as const,
          file: file.path,
          message: "The file contains a possible secret",
          startLine: secretLine,
        },
      ])
      // The manifest keeps the file known, so later runs do not read it again until it changes.
      return { manifest, reused: false, chunks: [] }
    }
    const chunks = yield* chunkFile(result.value, file.path, fileHash)
    return {
      manifest,
      reused: false,
      chunks: chunks.map((chunk) => ({
        stored: storedChunk(chunk),
        text: chunk.text,
        embedding: null,
        sparseVector: null,
        oldIndex: null,
      })),
    }
  })

const classifyAndCollectChunks = (
  knownFiles: ScannedFile[],
  extractor: typeof ContentExtractor.Service,
  chunkFile: ChunkFile,
  diagnostics: Ref.Ref<readonly IndexDiagnostic[]>,
  snapshot: Option.Option<IndexSnapshot>,
  contractMatches: boolean,
  retainedDtype: EmbeddingDtype,
  concurrency: number,
  secretPatterns: readonly RegExp[],
): Effect.Effect<Phase1Result, AllProcessorErrors | AllEmbedderErrors> =>
  Effect.gen(function* () {
    const allChunks: PreparedChunk[] = []
    const files: FileManifestEntry[] = []
    let reusedFiles = 0
    let processedFiles = 0
    const previousFiles = new Map(
      Option.match(snapshot, { onNone: () => [], onSome: (value) => value.files }).map((file) => [
        file.file,
        file,
      ]),
    )
    const previousEntries = new Map<string, IndexSnapshot["entries"]>()
    if (Option.isSome(snapshot)) {
      for (const entry of snapshot.value.entries) {
        previousEntries.set(entry.file, [...(previousEntries.get(entry.file) ?? []), entry])
      }
    }

    const sortedFiles = [...knownFiles].sort((left, right) => left.path.localeCompare(right.path))
    const preparedFiles = yield* Effect.forEach(
      sortedFiles,
      (file) =>
        prepareFile({
          file,
          previous: previousFiles.get(file.path),
          previousEntries: previousEntries.get(file.path) ?? [],
          contractMatches,
          retainedDtype,
          extractor,
          chunkFile,
          diagnostics,
          secretPatterns,
        }),
      { concurrency },
    )
    for (const prepared of preparedFiles) {
      if (prepared.manifest) files.push(prepared.manifest)
      allChunks.push(...prepared.chunks)
      if (prepared.reused) reusedFiles++
      else if (prepared.manifest) processedFiles++
    }
    return {
      chunks: allChunks,
      totalChunks: allChunks.length,
      files,
      reusedFiles,
      processedFiles,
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
  const modelRegistry = yield* ModelRegistry

  interface IndexContext {
    readonly eff: ReturnType<typeof mergeConfig>
    readonly config: Config
    readonly knownFiles: ScannedFile[]
    readonly diagnostics: Ref.Ref<readonly IndexDiagnostic[]>
    readonly chunkingOptions: ChunkingOptions
    readonly snapshot: Option.Option<IndexSnapshot>
    readonly contractMatches: boolean
    readonly sparseContractMatches: boolean
    readonly dims: number
    readonly denseModel: string
    readonly start: number
    readonly excludedRepositories: readonly ExcludedRepositories[]
  }

  interface FreshIndex {
    readonly status: IndexStatus
    readonly reusedFiles: number
    readonly start: number
    readonly excludedRepositories: readonly ExcludedRepositories[]
  }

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
      const denseModel = denseModelIdentity(config.embedder)
      const server = config.embedder.llamaServer
      yield* checkDenseSettings(config.embedder, embedder.settingsIdentity)
      const dims =
        server?.dimensions ??
        (yield* modelRegistry.get(config.embedder.model)).pipe(
          Option.match({ onNone: () => 0, onSome: (info) => info.dims }),
        )
      const { maxTokens, countTokens } = createTokenAwareChunking(
        eff.chunkTokens,
        embedder,
        sparseEmbedder,
      )
      const extensionRegistry = buildExtensionRegistry(eff.skipExtensions)

      yield* d.updateInteractive("Scanning source files...")
      const scanResult = yield* scanner.scanFiles(eff.ignoredPaths, eff.ignoreGitignore)

      const isSelected = pathMatcher(opts.onlyPaths) ?? (() => true)

      const { knownFiles, unknownFiles, unknownExtensions, largeFiles } = classifyFiles(
        scanResult.files.filter(({ path }) => isSelected(path)),
        extensionRegistry,
        new Set(eff.skipExtensions),
        config.maxFileBytes,
      )

      const start = yield* Clock.currentTimeMillis
      const matchesContract = ({ meta, sparseContract }: IndexManifest) =>
        meta.model === denseModel &&
        meta.dtype === config.embedder.dtype &&
        meta.dims === dims &&
        meta.chunkTokens === maxTokens &&
        sparseContractsEqual(sparseContract, sparseEmbedder.contract)

      const status = yield* indexStore.getFreshStatus((manifest) => {
        if (!matchesContract(manifest)) return false
        const selected = manifest.files.filter(({ file }) => isSelected(file))
        if (selected.length !== knownFiles.length) return false
        const previous = new Map(selected.map((file) => [file.file, file]))
        return knownFiles.every((file) => {
          const old = previous.get(file.path)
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
      const snapshot = yield* indexStore.loadIndexSnapshot
      const contractMatches = Option.isSome(snapshot) && matchesContract(snapshot.value)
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
        ...largeFiles.map(({ path, size }) => ({
          kind: "skipped-file" as const,
          file: path,
          message: `${formatBytes(size)} exceed the limit of ${formatBytes(config.maxFileBytes)} (maxFileBytes in .pix/config.json)`,
        })),
      ])

      if (unknownExtensions.size > 0) {
        yield* Ref.update(diagnostics, (prev) => [
          ...prev,
          ...unknownFiles.map((f) => ({
            kind: "skipped-file" as const,
            file: f,
            message: "unknown extension",
          })),
        ])
      }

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
        dims,
        denseModel,
        start,
        excludedRepositories: scanResult.excludedRepositories,
      }
    })

  /** Split a file, or reuse the boundaries when any project already split the same content. */
  const chunkFileWith = ({ chunkingOptions, denseModel, diagnostics }: IndexContext): ChunkFile => {
    const { maxTokens, overlapLines } = chunkingOptions
    const contract = JSON.stringify([denseModel, sparseEmbedder.contract, maxTokens, overlapLines])
    return (text, file, fileHash) =>
      Effect.gen(function* () {
        const key = chunkCacheKey(contract, file, fileHash)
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
        const encoded = encodeChunks({ chunks, diagnostics: reported })
        if (encoded) yield* embeddingCache.save([[key, encoded]])
        return chunks
      })
  }

  const scanAndChunkFiles = (ctx: IndexContext): Effect.Effect<Phase1Result, IndexError> =>
    Effect.gen(function* () {
      if (ctx.knownFiles.length === 0) {
        return {
          chunks: [],
          totalChunks: 0,
          files: [],
          reusedFiles: 0,
          processedFiles: 0,
        }
      }

      yield* d.updateInteractive(`Checking and chunking ${ctx.knownFiles.length} files...`)
      const phase1 = yield* classifyAndCollectChunks(
        ctx.knownFiles,
        extractor,
        chunkFileWith(ctx),
        ctx.diagnostics,
        ctx.snapshot,
        ctx.contractMatches,
        ctx.config.embedder.dtype,
        ctx.eff.concurrency,
        ctx.config.secretPatterns.map((pattern) => new RegExp(pattern)),
      )
      for (const { kind, file, startLine } of yield* Ref.get(ctx.diagnostics)) {
        if (kind === "skipped-secret")
          yield* d.log(`Skipped ${file}: possible secret on line ${startLine}`, "warn")
      }
      return phase1
    })

  /**
   * Walk all chunks and extract code identifiers via the IdentifierExtractor. Re-parses each chunk
   * independently (the chunker's overlap means the same identifier can appear in multiple chunks --
   * the build step aggregates those occurrences into the maps). The chunk's file path drives parser
   * dispatch inside the service.
   *
   * The `globalIndex` passed to the extractor is the chunk's position in the `phase1.chunks` array,
   * NOT `chunk.idx` (which is the per-file chunk position). The identifier scorers look up entries
   * by their global index in the loaded search data; using `chunk.idx` here would cause per-file
   * collisions where two different files' chunks (both at per-file `idx 0`) would map to the same
   * global entry, biasing results toward whichever file was indexed first.
   */
  const extractIdentifiersForChunks = (
    chunks: readonly PreparedChunk[],
    snapshot: Option.Option<IndexSnapshot>,
  ): Effect.Effect<IdentifierIndexMaps, never> =>
    Effect.gen(function* () {
      const all: Identifier[] = []
      const retainedIndexes = new Map<number, number>()
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]
        if (chunk.oldIndex !== null) {
          retainedIndexes.set(chunk.oldIndex, i)
          continue
        }
        if (chunk.text === null) continue
        const ids = yield* identifierExtractor.extractIdentifiers(chunk.stored.file, chunk.text, i)
        for (const id of ids) all.push(id)
      }
      return rebuildIdentifierIndex(
        Option.match(snapshot, { onNone: () => null, onSome: (value) => value.identifierIndex }),
        retainedIndexes,
        buildIdentifierIndex(all),
      )
    })

  const embedAndPersistChunks = (
    ctx: IndexContext,
    chunks: PreparedChunk[],
    totalChunks: number,
    identifierIndex: IdentifierIndexMaps,
    files: readonly FileManifestEntry[],
    reusedFiles: number,
    processedFiles: number,
  ): Effect.Effect<
    {
      chunks: number
      files: number
      totalLines: number
      byteSize: number
      cacheHits: number
      cacheMisses: number
      reusedFiles: number
      processedFiles: number
      denseBatchMs: number
      sparseBatchMs: number
    },
    IndexError
  > =>
    Effect.gen(function* () {
      const embeddedRef = yield* Ref.make(0)
      const cacheHits = yield* Ref.make(0)
      const cacheMisses = yield* Ref.make(0)
      let denseBatchMs = 0
      let sparseBatchMs = 0
      const { dims } = ctx
      const { dtype } = ctx.config.embedder
      const denseKey = (hash: string) => embeddingCacheKey(hash, ctx.denseModel, dims, dtype)
      const sparseKey = (hash: string) => sparseEmbeddingCacheKey(hash, sparseEmbedder.contract)
      const available = new Map<string, Embedding>()
      const availableSparse = new Map<string, SparseVector>()
      if (Option.isSome(ctx.snapshot)) {
        const { entries, meta } = ctx.snapshot.value
        for (const { contentHash: hash, vector, sparseVector } of entries) {
          available.set(embeddingCacheKey(hash, meta.model, meta.dims, meta.dtype), {
            vector,
            dims: meta.dims,
            dtype: meta.dtype,
          })
          if (ctx.sparseContractMatches) availableSparse.set(sparseKey(hash), sparseVector)
        }
      }
      const changed = chunks.filter((chunk) => chunk.oldIndex === null)
      const shared = yield* embeddingCache.load(
        changed.flatMap(({ stored }) => [
          ...[denseKey(stored.contentHash)].filter((key) => !available.has(key)),
          ...[sparseKey(stored.contentHash)].filter((key) => !availableSparse.has(key)),
        ]),
      )
      for (const { stored } of changed) {
        const dense = shared.get(denseKey(stored.contentHash))
        const vector = dense && decodeDense(dense, dims)
        if (vector) available.set(denseKey(stored.contentHash), { vector, dims, dtype })
        const sparse = shared.get(sparseKey(stored.contentHash))
        const sparseVector = sparse && decodeSparse(sparse)
        if (sparseVector) availableSparse.set(sparseKey(stored.contentHash), sparseVector)
      }
      const retainedIndexes = new Map<number, number>()
      const newTexts: { index: number; text: string }[] = []
      for (let index = 0; index < chunks.length; index++) {
        const chunk = chunks[index]!
        if (chunk.oldIndex !== null) retainedIndexes.set(chunk.oldIndex, index)
        else if (chunk.text !== null) newTexts.push({ index, text: chunk.text })
      }
      const bm25Index = rebuildBm25Index(
        Option.match(ctx.snapshot, { onNone: () => null, onSome: (value) => value.bm25Index }),
        retainedIndexes,
        newTexts,
        chunks.length,
      )
      const sparseIdf =
        ctx.sparseContractMatches && Option.isSome(ctx.snapshot)
          ? ctx.snapshot.value.sparseIdf
          : yield* d.spinner("Loading Sparse term weights...", sparseEmbedder.loadIdf)

      const stats = yield* d.progress(
        {
          message: `Preparing to embed ${totalChunks} chunks...`,
          max: totalChunks,
          stopMessage: "SQLite index saved",
        },
        indexStore.persistIndex({
          chunks: Stream.fromIterable(
            batchPreparedChunks(
              chunks,
              Math.max(ctx.eff.batchSize, ctx.config.sparseEmbedder.batchSize),
            ),
          ).pipe(
            Stream.mapEffect((batch: readonly PreparedChunk[]) =>
              Effect.gen(function* () {
                const keys = batch.map((chunk) => denseKey(chunk.stored.contentHash))
                const missingByKey = new Map<string, PreparedChunk>()
                for (let index = 0; index < keys.length; index++) {
                  const key = keys[index]!
                  const chunk = batch[index]!
                  if (!chunk.embedding && !available.has(key) && !missingByKey.has(key)) {
                    missingByKey.set(key, chunk)
                  }
                }
                const existingCacheHits = keys.filter(
                  (key, index) => !batch[index]!.embedding && available.has(key),
                ).length
                const duplicateCacheHits =
                  keys.filter((_, index) => !batch[index]!.embedding).length -
                  existingCacheHits -
                  missingByKey.size
                const missing = [...missingByKey.entries()]
                const missingSparseByKey = new Map<string, PreparedChunk>()
                for (const chunk of batch) {
                  const key = sparseKey(chunk.stored.contentHash)
                  if (
                    !chunk.sparseVector &&
                    !availableSparse.has(key) &&
                    !missingSparseByKey.has(key)
                  ) {
                    missingSparseByKey.set(key, chunk)
                  }
                }
                const missingSparse = [...missingSparseByKey.entries()]
                const batchEnd = (yield* Ref.get(embeddedRef)) + batch.length
                const batchLabel = `through chunk ${batchEnd}/${totalChunks}`
                if (missing.length > 0) {
                  yield* d.updateInteractive(`Dense embeddings · ${batchLabel}`)
                }
                const denseStart = yield* Clock.currentTimeMillis
                const embedded: Embedding[] = []
                for (let start = 0; start < missing.length; start += ctx.eff.batchSize) {
                  const group = missing.slice(start, start + ctx.eff.batchSize)
                  embedded.push(
                    ...(yield* embedder.batch(
                      group.map(([, chunk]) => chunk.text ?? ""),
                      ctx.eff.batchSize,
                    )),
                  )
                }
                denseBatchMs += (yield* Clock.currentTimeMillis) - denseStart
                if (missingSparse.length > 0) {
                  yield* d.updateInteractive(`Sparse embeddings · ${batchLabel}`)
                }
                const sparseStart = yield* Clock.currentTimeMillis
                const sparseVectors: SparseVector[] = []
                for (
                  let start = 0;
                  start < missingSparse.length;
                  start += ctx.config.sparseEmbedder.batchSize
                ) {
                  const group = missingSparse.slice(
                    start,
                    start + ctx.config.sparseEmbedder.batchSize,
                  )
                  sparseVectors.push(
                    ...(yield* sparseEmbedder.batch(group.map(([, chunk]) => chunk.text ?? ""))),
                  )
                }
                sparseBatchMs += (yield* Clock.currentTimeMillis) - sparseStart
                for (let index = 0; index < missing.length; index++) {
                  available.set(missing[index]![0], embedded[index]!)
                }
                for (let index = 0; index < missingSparse.length; index++) {
                  availableSparse.set(missingSparse[index]![0], sparseVectors[index]!)
                }
                // Saved per batch, so an interrupted run does not lose what it already computed.
                yield* embeddingCache.save([
                  ...missing.map(
                    ([key], index) => [key, encodeDense(embedded[index]!.vector)] as const,
                  ),
                  ...missingSparse.map(
                    ([key], index) => [key, encodeSparse(sparseVectors[index]!)] as const,
                  ),
                ])
                const embeddings = keys.map((key, index) => {
                  const retained = batch[index]!.embedding
                  if (retained) return retained
                  return available.get(key)!
                })
                const sparseEmbeddings = batch.map(
                  (chunk) =>
                    chunk.sparseVector ?? availableSparse.get(sparseKey(chunk.stored.contentHash))!,
                )
                yield* Ref.update(
                  cacheHits,
                  (hits) => hits + existingCacheHits + duplicateCacheHits,
                )
                yield* Ref.update(cacheMisses, (misses) => misses + missing.length)
                const count = yield* Ref.updateAndGet(embeddedRef, (n) => n + batch.length)
                yield* d.updateInteractive({
                  message:
                    count === totalChunks
                      ? "Finalizing SQLite index..."
                      : `Writing to SQLite · ${batchLabel}`,
                  setTo: count,
                })
                return batch.map(
                  (chunk, i) => [chunk.stored, embeddings[i]!, sparseEmbeddings[i]!] as const,
                )
              }),
            ),
          ),
          identifierIndex,
          bm25Index,
          files,
          model: ctx.denseModel,
          dims: ctx.dims,
          dtype: ctx.config.embedder.dtype,
          chunkTokens: ctx.chunkingOptions.maxTokens,
          sparseContract: sparseEmbedder.contract,
          sparseIdf,
          diagnostics: sortDiagnostics(yield* Ref.get(ctx.diagnostics)),
          devices: resolveDevices(ctx.snapshot),
        }),
      )
      return {
        ...stats,
        cacheHits: yield* Ref.get(cacheHits),
        cacheMisses: yield* Ref.get(cacheMisses),
        reusedFiles,
        processedFiles,
        denseBatchMs,
        sparseBatchMs,
      }
    })

  const buildIndexResult = (
    stats: {
      chunks: number
      files: number
      totalLines: number
      byteSize: number
      cacheHits: number
      cacheMisses: number
      reusedFiles: number
      processedFiles: number
      refresh: "full" | "incremental"
    },
    { diagnostics, snapshot, start, excludedRepositories }: IndexContext,
    brief: boolean,
  ): Effect.Effect<IndexResult> =>
    Effect.gen(function* () {
      const collected = sortDiagnostics(yield* Ref.get(diagnostics))
      if (!brief) yield* displayDiagnostics(d, collected)

      const end = yield* Clock.currentTimeMillis
      const durationSec = ((end - start) / 1000).toFixed(1)
      const activity =
        stats.refresh === "full"
          ? `Indexed ${stats.chunks} chunks from ${stats.files} files`
          : `Refreshed ${stats.processedFiles} file(s), reused ${stats.reusedFiles}`
      yield* d.log(`${activity} in ${durationSec}s`, "success")
      if (!brief)
        yield* d.log(
          `Embeddings: ${stats.cacheMisses} computed, ${stats.cacheHits} cache hit(s)`,
          "info",
        )

      yield* Effect.forEach(formatDeviceWarnings(yield* activeDevices), (warning) =>
        d.log(warning, "warn"),
      )

      return {
        success: true as const,
        refresh: stats.refresh,
        status: {
          chunks: stats.chunks,
          files: stats.files,
          totalLines: stats.totalLines,
          byteSize: stats.byteSize,
          validationErrors: [],
        },
        durationMs: end - start,
        cacheHits: stats.cacheHits,
        cacheMisses: stats.cacheMisses,
        reusedFiles: stats.reusedFiles,
        processedFiles: stats.processedFiles,
        diagnostics: collected,
        devices: yield* resolveDevices(snapshot),
        excludedRepositories,
      }
    })

  const freshIndexResult = (
    { status, reusedFiles, start, excludedRepositories }: FreshIndex,
    brief: boolean,
  ): Effect.Effect<IndexResult, IndexError> =>
    Effect.gen(function* () {
      if (!brief)
        yield* d.log(
          `Index already fresh (${status.files} files, ${status.chunks} chunks)`,
          "success",
        )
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
        devices: status.devices,
        excludedRepositories,
      }
    })

  const index = (opts: IndexOptions = {}): Effect.Effect<IndexResult, IndexError> =>
    Effect.gen(function* () {
      const brief = opts.brief === true
      const prepared = yield* d.spinner(
        "Checking source files...",
        Effect.gen(function* () {
          const ctx = yield* prepareIndexContext(opts)
          if ("status" in ctx) return ctx
          const setupStart = yield* Clock.currentTimeMillis
          if (embedder.prepare && ctx.knownFiles.length > 0) {
            yield* d.updateInteractive(`Starting Dense backend · ${embedder.limits.model}...`)
            yield* embedder.prepare
          }
          const backendSetupMs = (yield* Clock.currentTimeMillis) - setupStart
          const phase1 = yield* scanAndChunkFiles(ctx)
          yield* d.updateInteractive("Extracting code identifiers...")
          const identifierIndex = yield* extractIdentifiersForChunks(phase1.chunks, ctx.snapshot)
          return { ctx, phase1, backendSetupMs, identifierIndex }
        }),
      )
      if ("status" in prepared) return yield* freshIndexResult(prepared, brief)
      const { ctx, phase1, backendSetupMs, identifierIndex } = prepared
      const preparedAt = yield* Clock.currentTimeMillis
      const stats = yield* embedAndPersistChunks(
        ctx,
        phase1.chunks,
        phase1.totalChunks,
        identifierIndex,
        phase1.files,
        phase1.reusedFiles,
        phase1.processedFiles,
      )
      const persistedAt = yield* Clock.currentTimeMillis
      const timings = {
        backendSetupMs,
        preparationMs: preparedAt - ctx.start - backendSetupMs,
        embeddingAndWriteMs: persistedAt - preparedAt,
        denseBatchMs: stats.denseBatchMs,
        sparseBatchMs: stats.sparseBatchMs,
      }
      const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`
      if (!brief) {
        yield* d.log(
          `Prepare files ${seconds(timings.preparationMs)}${embedder.prepare ? ` · Dense startup ${seconds(backendSetupMs)}` : ""}`,
          "info",
        )
        yield* d.log(
          `Embed and save ${seconds(timings.embeddingAndWriteMs)} total · Dense batches ${seconds(timings.denseBatchMs)} · Sparse batches ${seconds(timings.sparseBatchMs)}`,
          "info",
        )
      }
      return yield* buildIndexResult(
        {
          ...stats,
          refresh: !ctx.contractMatches || Option.isNone(ctx.snapshot) ? "full" : "incremental",
        },
        ctx,
        brief,
      ).pipe(Effect.map((result) => ({ ...result, timings })))
    }).pipe(Effect.tap(projects.register))

  return { index } as const
})

export const IndexProjectLive = Layer.effect(IndexProject, make)

const displayDiagnostics = (
  d: typeof Display.Service,
  diagnostics: readonly IndexDiagnostic[],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { withoutParser, title, lines } = formatDiagnostics(diagnostics)
    if (withoutParser > 0)
      yield* d.log(
        `Used line-based chunking for ${withoutParser} files without an AST parser.`,
        "info",
      )
    if (lines.length > 0) yield* d.note(lines.join("\n"), title)
  })
