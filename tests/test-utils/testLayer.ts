import { NodePath } from "@effect/platform-node"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"

import { BenchProjectLive } from "../../src/application/bench-project.js"
import { ClearEmbeddingCacheLive } from "../../src/application/clear-embedding-cache.js"
import { GetStatusLive } from "../../src/application/get-status.js"
import { IndexProjectLive } from "../../src/application/index-project.js"
import { InitProjectLive } from "../../src/application/init-project.js"
import { QueryProjectLive } from "../../src/application/query-project.js"
import { ResetIndexLive } from "../../src/application/reset-index.js"
import type { Embedding } from "../../src/domain/chunk.ts"
import type { EmbeddingDtype } from "../../src/domain/dtype.js"
import type { IdentifierIndexMaps } from "../../src/domain/identifier-index.ts"
import type { FileManifestEntry, StoredChunk } from "../../src/domain/index-data.js"
import {
  Clipboard,
  ConfigStore,
  DeviceDetection,
  Display,
  Embedder,
  IdentifierExtractor,
  IndexStore,
  ProjectRegistry,
  ProjectSearch,
  QueryAliasStore,
  Scanner,
  SparseEmbedder,
  type Bm25Index,
} from "../../src/domain/ports.js"
import { ChunkerBase } from "../../src/services/chunker.js"
import { ConfigStoreLive } from "../../src/services/config-store.js"
import { ContentExtractorLive } from "../../src/services/content-extractor.js"
import { embeddingCacheLayer } from "../../src/services/embedding-cache.js"
import { IdentifierExtractorLive } from "../../src/services/identifier-extractor.js"
import { LlamaRerankerLive } from "../../src/services/llama-reranker.js"
import { ModelRegistryLive } from "../../src/services/models.js"
import { QueryAliasStoreLive } from "../../src/services/query-alias-store.js"
import { SqliteIndexStoreBase } from "../../src/services/sqlite-index-store.js"
import { sqliteIndexDatabaseLayer } from "../../src/services/sqlite-index-store/client.js"
import { TEST_INDEX_CONTRACT, TEST_SPARSE_CONTRACT } from "./fixtures.js"
import { memoryFsLayer } from "./memfs.js"
import { silentDisplay } from "./silentDisplay.js"

/** Complete generated index snapshot used to seed SQLite-backed tests. */
export interface TestIndexSeed {
  readonly chunks: readonly (readonly [StoredChunk, Embedding])[]
  readonly bm25Index: Bm25Index
  readonly identifierIndex?: IdentifierIndexMaps
  readonly files?: readonly FileManifestEntry[]
  readonly dims?: number
  readonly dtype?: EmbeddingDtype
}

export interface TestLayerOptions {
  readonly contents?: FileTree
  readonly scannerLayer?: Layer.Layer<Scanner, never, FileSystem>
  readonly embedderLayer?: Layer.Layer<Embedder, never, FileSystem>
  readonly sparseEmbedderLayer?: Layer.Layer<SparseEmbedder, never, FileSystem>
  readonly configStoreLayer?: Layer.Layer<ConfigStore, never, FileSystem>
  readonly indexStoreLayer?: Layer.Layer<
    IndexStore,
    never,
    FileSystem | ConfigStore | SqlClient.SqlClient
  >
  readonly identifierExtractorLayer?: Layer.Layer<IdentifierExtractor, never, FileSystem>
  readonly clipboardLayer?: Layer.Layer<Clipboard>
  readonly queryAliasStoreLayer?: Layer.Layer<QueryAliasStore, never, FileSystem>
  readonly projectRegistryLayer?: Layer.Layer<ProjectRegistry>
  readonly projectSearchLayer?: Layer.Layer<ProjectSearch>
  readonly displayLayer?: Layer.Layer<Display>
  readonly deviceDetectionLayer?: Layer.Layer<DeviceDetection>
  readonly cleanStore?: boolean
  /** Database of the shared embedding cache. Defaults to a private one in memory. */
  readonly embeddingCache?: string | null
  readonly indexSeed?: TestIndexSeed
}

const defaultScannerLayer = Layer.succeed(Scanner, {
  scanFiles: (_ignoredPaths: readonly string[], _ignoreGitignore?: boolean) =>
    Effect.succeed({ files: [], skipped: [], excludedRepositories: [] }),
})

/** Zero-vector Dense embedder used when a test does not need real inference. */
export const defaultEmbedderLayer = Layer.succeed(Embedder, {
  limits: {
    model: "Xenova/all-MiniLM-L6-v2",
    hardTokenLimit: 512,
    maxInputTokens: 512,
  },
  countTokens: () => Effect.succeed(0),
  embed: () => Effect.succeed({ vector: new Float32Array(384), dims: 384, dtype: "fp32" as const }),
  batch: (texts: readonly string[]) =>
    Effect.succeed(
      texts.map(() => ({ vector: new Float32Array(384), dims: 384, dtype: "fp32" as const })),
    ),
  getDevice: Effect.succeed(undefined),
  createForDevice: () =>
    Effect.succeed({
      limits: {
        model: "Xenova/all-MiniLM-L6-v2",
        hardTokenLimit: 512,
        maxInputTokens: 512,
      },
      countTokens: () => Effect.succeed(0),
      embed: () =>
        Effect.succeed({ vector: new Float32Array(384), dims: 384, dtype: "fp32" as const }),
      batch: (texts: readonly string[]) =>
        Effect.succeed(
          texts.map(() => ({
            vector: new Float32Array(384),
            dims: 384,
            dtype: "fp32" as const,
          })),
        ),
    }),
})

/** Empty-vector Sparse embedder used when a test does not need real inference. */
export const defaultSparseEmbedderLayer = Layer.succeed(SparseEmbedder, {
  contract: TEST_SPARSE_CONTRACT,
  limits: {
    model: TEST_SPARSE_CONTRACT.model,
    hardTokenLimit: 512,
    maxInputTokens: 512,
  },
  countTokens: () => Effect.succeed(0),
  batch: (texts: readonly string[]) => Effect.succeed(texts.map(() => ({ terms: [] as const }))),
  createForDevice: () =>
    Effect.succeed({
      limits: {
        model: TEST_SPARSE_CONTRACT.model,
        hardTokenLimit: 512,
        maxInputTokens: 512,
      },
      countTokens: () => Effect.succeed(0),
      batch: (texts: readonly string[]) =>
        Effect.succeed(texts.map(() => ({ terms: [] as const }))),
    }),
  getDevice: Effect.succeed(undefined),
  loadIdf: Effect.succeed([]),
  tokenizeQuery: () => Effect.succeed({ tokenIds: [], contract: TEST_SPARSE_CONTRACT }),
})

const defaultDeviceDetectionLayer = Layer.succeed(DeviceDetection, {
  detectAll: () => Effect.succeed(["cpu"] as const),
})

const defaultClipboardLayer = Layer.succeed(Clipboard, {
  copy: () => Effect.void,
})

const requireClosedLayer = <A, E>(testLayer: Layer.Layer<A, E, never>): Layer.Layer<A, E> =>
  testLayer

/**
 * Builds the full application layer for integration testing. Replaces real FileSystem with
 * in-memory variant and mocks Scanner plus Dense/Sparse embedders. Mirrors the production layers.
 */
export const testLayer = (opts: TestLayerOptions = {}) => {
  const {
    contents = {},
    scannerLayer,
    embedderLayer,
    sparseEmbedderLayer,
    configStoreLayer,
    indexStoreLayer,
    identifierExtractorLayer,
    clipboardLayer,
    queryAliasStoreLayer,
    projectRegistryLayer,
    projectSearchLayer,
    displayLayer,
    deviceDetectionLayer,
    cleanStore,
    embeddingCache = ":memory:",
    indexSeed,
  } = opts

  const memFs = requireClosedLayer(memoryFsLayer(contents))

  const selectedConfigStore = configStoreLayer ?? ConfigStoreLive
  const selectedIndexStore = indexStoreLayer ?? SqliteIndexStoreBase
  const databaseLayer = sqliteIndexDatabaseLayer(":memory:")
  const configuredIndexStore = Layer.provideMerge(
    selectedIndexStore,
    Layer.merge(selectedConfigStore, databaseLayer),
  )
  const configuredChunker = Layer.provideMerge(ChunkerBase, selectedConfigStore)

  const servicesLayer = Layer.mergeAll(
    NodePath.layer,
    selectedConfigStore,
    ModelRegistryLive,
    scannerLayer ?? defaultScannerLayer,
    embedderLayer ?? defaultEmbedderLayer,
    sparseEmbedderLayer ?? defaultSparseEmbedderLayer,
    LlamaRerankerLive,
    configuredIndexStore,
    embeddingCacheLayer(embeddingCache),
    projectRegistryLayer ??
      Layer.mock(ProjectRegistry, {
        register: Effect.void,
        checkoutOf: () => Effect.succeed(process.cwd()),
        resolve: (name) => Effect.succeed([{ root: `/${name}`, directory: "" }]),
      }),
    projectSearchLayer ?? Layer.mock(ProjectSearch, {}),
    queryAliasStoreLayer ?? QueryAliasStoreLive,
    ContentExtractorLive,
    identifierExtractorLayer ?? IdentifierExtractorLive,
    deviceDetectionLayer ?? defaultDeviceDetectionLayer,
    configuredChunker,
  )

  const infraLayer = requireClosedLayer(Layer.provideMerge(servicesLayer, memFs))

  const useCaseLayer = Layer.mergeAll(
    InitProjectLive,
    GetStatusLive,
    QueryProjectLive,
    IndexProjectLive,
    ResetIndexLive,
    BenchProjectLive,
    ClearEmbeddingCacheLive,
  )

  const appLayer = Layer.provideMerge(useCaseLayer, infraLayer)

  const baseLayers = Layer.merge(appLayer, clipboardLayer ?? defaultClipboardLayer)
  const withDisplay = requireClosedLayer(
    Layer.provideMerge(baseLayers, displayLayer ?? silentDisplay().layer),
  )
  const completeLayer = withDisplay

  const seededLayer = indexSeed
    ? requireClosedLayer(
        Layer.provideMerge(
          Layer.effectDiscard(
            Effect.gen(function* () {
              const store = yield* IndexStore
              yield* store.persistIndex({
                chunks: indexSeed.chunks.map(
                  ([chunk, embedding]) => [chunk, embedding, { terms: [] }] as const,
                ),
                identifierIndex: indexSeed.identifierIndex ?? { exact: {}, split: {} },
                bm25Index: indexSeed.bm25Index,
                files: indexSeed.files ?? [],
                ...TEST_INDEX_CONTRACT,
                dims: indexSeed.dims ?? 384,
                dtype: indexSeed.dtype ?? "fp32",
                sparseIdf: [],
                diagnostics: [],
              })
            }),
          ),
          completeLayer,
        ),
      )
    : completeLayer

  if (cleanStore) {
    const cleanStoreLayer = Layer.effectDiscard(
      Effect.gen(function* () {
        const fs = yield* FileSystem
        const exists = yield* fs.exists(".pix")
        if (exists) {
          yield* fs.remove(".pix", { recursive: true })
        }
        yield* Effect.addFinalizer(() =>
          Effect.orDie(
            Effect.gen(function* () {
              const fs2 = yield* FileSystem
              const exists2 = yield* fs2.exists(".pix")
              if (exists2) yield* fs2.remove(".pix", { recursive: true })
            }),
          ),
        )
      }),
    )
    return requireClosedLayer(Layer.provideMerge(cleanStoreLayer, seededLayer))
  }

  return requireClosedLayer(seededLayer)
}
