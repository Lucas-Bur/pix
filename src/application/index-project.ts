import { Clock, Context, Effect, Layer, Option } from "effect"

import type { Embedding } from "../domain/chunk.js"
import { denseModelIdentity } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import type { IndexDevices } from "../domain/device.js"
import {
  countNeededParsers,
  UNKNOWN_FILE_TYPE,
  type IndexDiagnostic,
  type MissingParser,
} from "../domain/diagnostics.js"
import type { AllEmbedderErrors, IndexError } from "../domain/errors.js"
import type { IdentifierIndexMaps } from "../domain/identifier-index.js"
import { fitsContract } from "../domain/index-data.js"
import type { IndexContract } from "../domain/index-data.js"
import type { IndexResponse } from "../domain/index.js"
import { Display } from "../domain/ports.js"
import {
  ConfigStore,
  Scanner,
  Embedder,
  SparseEmbedder,
  IndexStore,
  EmbeddingCache,
  ProjectRegistry,
  ParserStore,
  type IndexOptions,
  type IndexSnapshot,
  type PersistIndexInput,
  type IndexStatus,
} from "../domain/ports.js"
import type { ExcludedRepositories } from "../domain/repositories.js"
import { sparseContractsEqual } from "../domain/sparse.js"
import type { SparseVector } from "../domain/sparse.js"
import { mergeConfig } from "../lib/config/validation.js"
import { checkDenseSettings } from "../lib/dense-settings.js"
import {
  decodeDense,
  decodeSparse,
  embeddingCacheKey,
  encodeDense,
  encodeSparse,
  sparseEmbeddingCacheKey,
} from "../lib/embedding-cache.js"
import { embedWithinLimit } from "../lib/file-start.js"
import { formatDeviceWarnings } from "../lib/formatting/devices.js"
import { formatDiagnostics, formatMissingParsers } from "../lib/formatting/diagnostics.js"
import { classifyFiles, parserForFile } from "../lib/indexable-files.js"
import { pathMatcher } from "../lib/path-filter.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { rebuildBm25Index } from "../lib/retrieval/bm25.js"
import { buildIdentifierIndex, rebuildIdentifierIndex } from "../lib/retrieval/identifier-index.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
import { createTokenAwareChunking } from "../lib/token-count.js"
import { ensureConfig } from "./ensure-config.js"
import type { StatusResult } from "./get-status.js"
import { findMissingParsers } from "./missing-parsers.js"
import { makePrepareFiles, type PreparationInput, type PreparedFiles } from "./prepare-files.js"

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
  /** Dense vectors that need no inference. */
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

const sortDiagnostics = (diagnostics: readonly IndexDiagnostic[]): readonly IndexDiagnostic[] =>
  [...diagnostics].sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      (left.startLine ?? Number.POSITIVE_INFINITY) -
        (right.startLine ?? Number.POSITIVE_INFINITY) ||
      left.kind.localeCompare(right.kind) ||
      left.message.localeCompare(right.message),
  )

export class IndexProject extends Context.Service<
  IndexProject,
  {
    readonly index: (opts?: IndexOptions) => Effect.Effect<IndexResult, IndexError>
  }
>()("IndexProject") {}

const make = Effect.gen(function* () {
  const configStore = yield* ConfigStore
  const scanner = yield* Scanner
  const embedder = yield* Embedder
  const sparseEmbedder = yield* SparseEmbedder
  const indexStore = yield* IndexStore
  const embeddingCache = yield* EmbeddingCache
  const projects = yield* ProjectRegistry
  const d = yield* Display
  const parserStore = yield* ParserStore
  const prepareFiles = yield* makePrepareFiles

  interface IndexContext extends PreparationInput {
    readonly eff: ReturnType<typeof mergeConfig>
    readonly config: Config
    readonly contractMatches: boolean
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

      const parserFor = (file: string) => parserForFile(file, extensionRegistry)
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
      const knownDiagnostics: readonly IndexDiagnostic[] = [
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
          message: UNKNOWN_FILE_TYPE,
        })),
      ]

      return {
        eff,
        config,
        knownFiles,
        knownDiagnostics,
        countTokens,
        snapshot,
        contractMatches,
        contract,
        missingParser,
        outdatedFiles: outdated(previousDiagnostics),
        concurrency: eff.concurrency,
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

  const planVectors = ({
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

  /** Compute all missing vectors, then replace the index in one short transaction. */
  const embedAndPersistChunks = (
    { snapshot, contract, eff, config }: IndexContext,
    { chunks, files, fileStarts, documentTexts }: PreparedFiles,
    identifierIndex: IdentifierIndexMaps,
    retainedIndexes: ReadonlyMap<number, number>,
    diagnostics: readonly IndexDiagnostic[],
  ) =>
    Effect.gen(function* () {
      const { missing, cacheHits, cacheMisses, compute } = yield* planVectors({
        chunks,
        fileStarts,
        snapshot,
        contract,
        batchSizes: { dense: eff.batchSize, sparse: config.sparseEmbedder.batchSize },
      })
      const bm25Index = rebuildBm25Index(
        Option.match(snapshot, { onNone: () => null, onSome: (value) => value.bm25Index }),
        retainedIndexes,
        chunks.flatMap((chunk, index) => ("text" in chunk ? [{ index, text: chunk.text }] : [])),
        chunks.length,
      )
      const sparseIdf =
        Option.isSome(snapshot) &&
        sparseContractsEqual(snapshot.value.sparseContract, contract.sparseContract)
          ? snapshot.value.sparseIdf
          : yield* d.spinner("Loading Sparse term weights...", sparseEmbedder.loadIdf)

      return yield* d.progress(
        {
          message: `Preparing ${chunks.length} chunks...`,
          max: Math.max(1, missing),
          stopMessage: "SQLite index saved",
        },
        Effect.gen(function* () {
          const { denseBatchMs, sparseBatchMs, ...vectors } = yield* compute
          yield* d.updateInteractive(`Writing ${chunks.length} chunks to SQLite...`)
          const devices = yield* resolveDevices(snapshot)
          const stats = yield* indexStore.persistIndex({
            ...contract,
            ...vectors,
            documentTexts,
            identifierIndex,
            bm25Index,
            importNames: buildImportNameIndex(files),
            files,
            sparseIdf,
            diagnostics,
            devices,
          })
          return { stats, devices, cacheHits, cacheMisses, denseBatchMs, sparseBatchMs }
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
          const prepared = yield* prepareFiles(ctx)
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
      const diagnostics = sortDiagnostics(prepared.diagnostics)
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
