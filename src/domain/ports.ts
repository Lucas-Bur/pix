import { Context, Effect, Option } from "effect"
import type { Stream } from "effect"

import type { Chunk, Embedding } from "./chunk.js"
import type { Config } from "./config.js"
import type { ChannelDevice, DeviceType, IndexDevices } from "./device.js"
import type { IndexDiagnostic } from "./diagnostics.js"
import type { EmbeddingDtype } from "./dtype.js"
import type { DtypeMismatchError, IndexMeta, VectorDecodeError } from "./dtype.js"
import type {
  AllConfigErrors,
  ClipboardError,
  AliasNotFoundError,
  AliasStoreError,
  AliasValidationError,
  ChunkValidationError,
  ConfigError,
  ConfigMalformedError,
  ConfigNotFoundError,
  ConfigValidationError,
  DiskFullError,
  InteractiveError,
  NoIndexError,
  ProjectSearchError,
  StoreError,
  ModelLoadError,
  InferenceError,
  TokenLimitError,
  AllProcessorErrors,
} from "./errors.js"
import type { IdentifierIndexMaps } from "./identifier-index.js"
import type { Identifier } from "./identifier.js"
import type { FileManifestEntry, StoredChunk } from "./index-data.js"
import type { ModelServerStatus } from "./model-server.js"
import type { ModelInfo, ModelTokenLimits } from "./models.js"
import type { RegisteredProject } from "./project.js"
import type { QueryAlias, QueryAliasOptions } from "./query-alias.js"
import type { ProjectQueryResponse, QueryRequest } from "./query.js"
import type { ExcludedRepositories } from "./repositories.js"
import type { ChannelScores, ProductionProfileName } from "./retrieval.js"
import type { SparseContract, SparseQuery, SparseTerm, SparseVector } from "./sparse.js"

// === Index options ===

/** Options for the index operation, typically from CLI flags. */
export interface IndexOptions {
  readonly batchSize?: number
  readonly chunkTokens?: number
  readonly chunkConcurrency?: number
  readonly skipExtensions?: readonly string[]
  readonly ignorePaths?: readonly string[]
  /** Refresh only files that match one of these patterns. All others stay as indexed before. */
  readonly onlyPaths?: readonly string[]
  readonly ignoreGitignore?: boolean
  /** Leave out details about the run, because another command only needs a fresh index. */
  readonly brief?: boolean
}

// === Scan result types ===

/** A file or directory that was skipped during scanning and why. */
export interface SkippedEntry {
  readonly path: string
  readonly reason: string
}

/** Result of a file scan: discovered files and entries that were skipped. */
export interface ScanResult {
  readonly files: readonly ScannedFile[]
  readonly skipped: readonly SkippedEntry[]
  /** Repositories in ignored directories. They are often the code that a user expects to find. */
  readonly excludedRepositories: readonly ExcludedRepositories[]
}

/** Source file discovered with cheap freshness metadata from the same directory walk. */
export interface ScannedFile {
  /** Path relative to the project root, with forward slashes. */
  readonly path: string
  readonly mtimeMs: number
  readonly size: number
  /** A file without an extension that names its interpreter in the first line. */
  readonly isScript?: boolean
}

// === ConfigStore Port ===

/** A conflict found during config heal — a field value that violates a coupled rule. */
export interface HealConflict {
  /** Dotted path to the conflicting field (e.g. "embedder.dtype"). */
  readonly field: string
  /** The invalid value currently in the config. */
  readonly currentValue: string
  /** Valid values the user/agent can choose from. */
  readonly validOptions: readonly string[]
  /** Human-readable explanation of why this is a conflict. */
  readonly reason: string
  /** True if the conflict was auto-resolved with a default value. */
  readonly healed: boolean
  /** The value applied if healed (undefined if not healed). */
  readonly healedValue?: string
}

/** Result of healConfig — the healed config plus a list of all conflicts found. */
interface HealPlan {
  readonly config: Config
  readonly conflicts: ReadonlyArray<HealConflict>
}

/** Port for reading/writing `.pix/config.json`. */
export class ConfigStore extends Context.Service<
  ConfigStore,
  {
    /** Read and heal config in memory. Fails on unhealable conflicts (unknown model). */
    readonly readConfig: Effect.Effect<Config, AllConfigErrors>
    /** Read and heal config, returning a full plan with all conflicts (including unhealed). */
    readonly healConfig: Effect.Effect<
      HealPlan,
      ConfigError | ConfigNotFoundError | ConfigMalformedError | ConfigValidationError
    >
    readonly writeConfig: (config: Config) => Effect.Effect<void, ConfigError | DiskFullError>
    readonly configExists: Effect.Effect<boolean>
  }
>()("ConfigStore") {}

// === ModelRegistry Port ===

/** Port for querying embedding model metadata (dtypes, dims, defaults). */
export class ModelRegistry extends Context.Service<
  ModelRegistry,
  {
    /** Look up model info by HuggingFace model identifier. Returns Option.none if unknown. */
    readonly get: (id: string) => Effect.Effect<Option.Option<ModelInfo>>
    /** List all registered model IDs. */
    readonly list: Effect.Effect<readonly string[]>
  }
>()("ModelRegistry") {}

// === Scanner Port ===

/** Port for discovering files to index. */
export class Scanner extends Context.Service<
  Scanner,
  {
    /**
     * Scan project files, applying hierarchical .gitignore rules (unless ignoreGitignore is true),
     * ignoredPaths patterns, and .git/info/exclude. Returns all discovered files. Per-entry skips
     * are reported in ScanResult.skipped. Fatal errors are caught and logged as skipped entries.
     */
    readonly scanFiles: (
      ignoredPaths: readonly string[],
      ignoreGitignore?: boolean,
    ) => Effect.Effect<ScanResult, never>
  }
>()("Scanner") {}

// === ContentExtractor Port ===

/** Port for extracting text content from files. */
export class ContentExtractor extends Context.Service<
  ContentExtractor,
  {
    /** Extract text from a file. Fails with AllProcessorErrors if the format is unsupported. */
    readonly extract: (file: string) => Effect.Effect<string, AllProcessorErrors>
  }
>()("ContentExtractor") {}

// === Chunker Port ===

/** Token-aware options for production chunk planning. */
export interface ChunkingOptions {
  /** Maximum composite token count for one embedding chunk. */
  readonly maxTokens: number
  /** Number of source lines to overlap only for parserless fallback chunks. */
  readonly overlapLines: number
  /** Count tokens with all active embedding tokenizers and return the larger count. */
  readonly countTokens: (
    text: string,
  ) => Effect.Effect<number, ModelLoadError | InferenceError | TokenLimitError>
  /** Receive non-fatal parser and oversized-chunk diagnostics. */
  readonly onDiagnostic: (diagnostic: IndexDiagnostic) => Effect.Effect<void>
}

/** Port for splitting source text into chunks for embedding. */
export class Chunker extends Context.Service<
  Chunker,
  {
    /**
     * Chunk raw text with a logical file path. Production callers provide actual tokenizer counts;
     * callers without options receive structural chunks for corpus preparation and unit tests.
     */
    readonly chunkText: (
      text: string,
      file: string,
      options?: ChunkingOptions,
    ) => Effect.Effect<readonly Chunk[], ModelLoadError | InferenceError | TokenLimitError>
  }
>()("Chunker") {}

// === IdentifierExtractor Port ===

/** Port for extracting code identifiers from source text. */
export class IdentifierExtractor extends Context.Service<
  IdentifierExtractor,
  {
    /**
     * Extract named identifiers (functions, types, values) from a chunk via the language's
     * tree-sitter grammar. The `file` argument drives parser dispatch (TS for `.ts`/`.js`, TSX for
     * `.tsx`/`.jsx`; non-code extensions return []). Returns the identifier name, language-agnostic
     * kind, and the chunk's index. Tree-sitter always produces a (possibly partial) parse tree, so
     * this never fails -- malformed input is silently allowed.
     */
    readonly extractIdentifiers: (
      file: string,
      text: string,
      chunkIndex: number,
    ) => Effect.Effect<readonly Identifier[], never>
  }
>()("IdentifierExtractor") {}

// === Embedder Port ===

/** Configuration for creating an embedder for a specific device. */
export interface EmbedderDeviceConfig {
  readonly device: DeviceType
  readonly model: string
  readonly dtype: EmbeddingDtype
  readonly dims: number
  readonly hardTokenLimit?: number
  readonly maxInputTokens?: number
  readonly batchSize?: number
}

/** Token limits reported by a loaded embedding adapter. */
export interface EmbeddingLimits extends ModelTokenLimits {
  /** Model identifier used for diagnostics. */
  readonly model: string
}

/** An embedder instance bound to a specific device configuration. */
export interface BoundEmbedder {
  readonly limits: EmbeddingLimits
  /** Count one input with special tokens and truncation disabled. */
  readonly countTokens: (text: string) => Effect.Effect<number, ModelLoadError | InferenceError>
  readonly embed: (
    text: string,
  ) => Effect.Effect<Embedding, ModelLoadError | InferenceError | TokenLimitError>
  readonly batch: (
    texts: readonly string[],
    batchLimit?: number,
  ) => Effect.Effect<ReadonlyArray<Embedding>, ModelLoadError | InferenceError | TokenLimitError>
}

/** Configuration for creating a sparse embedder bound to one benchmark device and batch size. */
export interface SparseDeviceConfig {
  readonly device: DeviceType
  readonly batchSize: number
}

/** A sparse embedder instance bound to a specific device and batch size. */
export interface BoundSparseEmbedder {
  readonly limits: EmbeddingLimits
  /** Count one input with special tokens and truncation disabled. */
  readonly countTokens: (text: string) => Effect.Effect<number, ModelLoadError | InferenceError>
  /** Encode a batch of source chunks into learned sparse vectors. */
  readonly batch: (
    texts: readonly string[],
  ) => Effect.Effect<ReadonlyArray<SparseVector>, ModelLoadError | InferenceError | TokenLimitError>
}

/** Port for creating vector embeddings from text. */
export class Embedder extends Context.Service<
  Embedder,
  {
    /** Dense configuration captured when the runtime opened the backend. */
    readonly settingsIdentity?: string
    /** Prepare a lazily loaded runtime when indexing or benchmarking needs to embed inputs. */
    readonly prepare?: Effect.Effect<void, ModelLoadError>
    /** Token limits reported by the loaded active Dense tokenizer/model. */
    readonly limits: EmbeddingLimits
    /** Count one input with special tokens and truncation disabled. */
    readonly countTokens: (text: string) => Effect.Effect<number, ModelLoadError | InferenceError>
    /** Embed a single text. Fails with ModelLoadError or InferenceError. */
    readonly embed: (
      text: string,
    ) => Effect.Effect<Embedding, ModelLoadError | InferenceError | TokenLimitError>
    /** Batch-embed texts. Fails with ModelLoadError or InferenceError. */
    readonly batch: (
      texts: readonly string[],
      batchLimit?: number,
    ) => Effect.Effect<readonly Embedding[], ModelLoadError | InferenceError | TokenLimitError>
    /** Device that runs the model, or `undefined` while a lazily loaded runtime has not started. */
    readonly getDevice: Effect.Effect<ChannelDevice | undefined>
    /** Create a fresh embedder instance for a specific device (used by benchmark). */
    readonly createForDevice: (
      cfg: EmbedderDeviceConfig,
    ) => Effect.Effect<BoundEmbedder, ModelLoadError>
  }
>()("Embedder") {}

/** One candidate scored by the reranker. */
interface RerankedCandidate {
  /** Position of the candidate in the submitted document list. */
  readonly index: number
  /** Model-specific relevance; higher is better, the scale is not normalized. */
  readonly score: number
}

/** Reorder a bounded list of candidates by relevance to a query, best first. */
export class Reranker extends Context.Service<
  Reranker,
  {
    /** Start a pix-owned model ahead of the first ranking. Does nothing for an external server. */
    readonly prepare: (
      settings: NonNullable<Config["reranker"]>,
    ) => Effect.Effect<void, ModelLoadError>
    readonly rank: (
      settings: NonNullable<Config["reranker"]>,
      query: string,
      documents: readonly string[],
    ) => Effect.Effect<readonly RerankedCandidate[], InferenceError>
  }
>()("Reranker") {}

/** Port for learned sparse document and query encoding. */
export class SparseEmbedder extends Context.Service<
  SparseEmbedder,
  {
    /** Versioned model/tokenizer/IDF contract used for persistence and reuse checks. */
    readonly contract: SparseContract
    /** Token limits reported by the loaded sparse document tokenizer/model. */
    readonly limits: EmbeddingLimits
    /** Count one document with special tokens and truncation disabled. */
    readonly countTokens: (text: string) => Effect.Effect<number, ModelLoadError | InferenceError>
    /** Encode source chunks with the learned document transformer. */
    readonly batch: (
      texts: readonly string[],
    ) => Effect.Effect<readonly SparseVector[], ModelLoadError | InferenceError | TokenLimitError>
    /** Device that runs the document model, or `undefined` while the model has not been loaded. */
    readonly getDevice: Effect.Effect<ChannelDevice | undefined>
    /** Create a fresh sparse encoder for an explicit device and batch size (used by benchmark). */
    readonly createForDevice: (
      cfg: SparseDeviceConfig,
    ) => Effect.Effect<BoundSparseEmbedder, ModelLoadError>
    /** Load and hash-verify the complete static query-IDF table for index persistence. */
    readonly loadIdf: Effect.Effect<readonly SparseTerm[], ModelLoadError>
    /** Tokenize a query for SQLite's persisted static IDF lookup. */
    readonly tokenizeQuery: (
      text: string,
    ) => Effect.Effect<SparseQuery, ModelLoadError | InferenceError>
  }
>()("SparseEmbedder") {}

// === DeviceDetection Port ===

/** Port for detecting available embedding compute devices. */
export class DeviceDetection extends Context.Service<
  DeviceDetection,
  {
    /** Test all devices independently and return the working devices in priority order. */
    readonly detectAll: (
      model: string,
      dtype: EmbeddingDtype,
    ) => Effect.Effect<readonly DeviceType[], never>
  }
>()("DeviceDetection") {}

// === IndexStore Port ===

/** Pre-built BM25 corpus statistics stored in the SQLite index. */
export interface Bm25Index {
  readonly avgChunkLength: number
  readonly chunkLengths: readonly number[]
  readonly docFreqs: Record<string, number>
  readonly chunkTfs: Record<string, ReadonlyArray<readonly [number, number]>>
}

/** A single scored chunk from a scorer, before RRF fusion. */
export interface RankedChunk {
  readonly chunkIndex: number
  readonly score: number
}

/** Chunk metadata shared by retrieval channels and result hydration. */
export interface ChunkMetadata {
  readonly index: number
  readonly id: string
  readonly idx: number
  readonly file: string
  readonly startLine: number
  readonly endLine: number
  readonly startOffset: number
  readonly endOffset: number
  readonly contentHash: string
}

/** Chunk metadata plus its vector, loaded only for incremental index planning. */
export interface ChunkEntry extends ChunkMetadata {
  readonly vector: Float32Array
  readonly sparseVector: SparseVector
}

/** All index data needed at query time for hybrid search. */
export interface SearchData {
  readonly entries: readonly ChunkMetadata[]
  readonly bm25Index: Bm25Index
  /**
   * Identifier index for the identity and camelCase scoring channels. Empty maps if the file is
   * missing.
   */
  readonly identifierIndex: IdentifierIndexMaps
  readonly malformedLines: number
}

/** Options for searching the vector store. All fields are optional — omitted = use default. */
export interface SearchOptions {
  /** Maximum number of results to return. Default: no limit. */
  readonly topK?: number
  /**
   * Gitignore-style patterns. Files matching any pattern are excluded from results. Default: no
   * filtering.
   */
  readonly ignorePaths?: readonly string[]
  /**
   * Gitignore-style patterns. Only files matching at least one pattern are included. Default: no
   * filtering.
   */
  readonly onlyPaths?: readonly string[]
  /** Number of live source lines to load before and after each selected result. */
  readonly contextLines?: number
  /** Skip source hydration and return metadata-only results. */
  readonly noContent?: boolean
  /** Return each file once with its best chunk; `topK` then counts files. */
  readonly groupByFile?: boolean
  /** Explicit production retrieval profile. */
  readonly profile?: ProductionProfileName
}

/** Inclusive 1-based line range. */
export interface LineRange {
  readonly startLine: number
  readonly endLine: number
}

/** A single search result from a semantic query. Results are sorted by `rank` ascending. */
export interface SearchResult {
  /** 1-based position. The only field that defines the result order. */
  readonly rank: number
  /**
   * Fused score of all retrieval channels on a [0, ~1] scale. It defines the order unless a
   * reranker reordered the result.
   */
  readonly score: number
  /** Reranker score that placed this result; absent when no reranker scored it. */
  readonly rerankScore?: number
  /** Repository-relative file path of the source file. */
  readonly file: string
  /** 1-based start line of the chunk in the source file. */
  readonly startLine: number
  /** 1-based end line (inclusive) of the chunk in the source file. */
  readonly endLine: number
  /** Further matches in this file, best first. Only present when results are grouped by file. */
  readonly otherRanges?: readonly LineRange[]
  /** The chunk's source text, or null when metadata-only output was requested. */
  readonly text: string | null
  /** Lines immediately preceding the chunk. Null when not requested or when truncated. */
  readonly contextBefore: string | null
  /** Lines immediately following the chunk. Null when not requested or when truncated. */
  readonly contextAfter: string | null
}

/** Result of a reset operation — what was deleted and how many bytes were freed. */
export interface ResetResult {
  readonly deletedChunks: boolean
  readonly deletedVectors: boolean
  readonly freedBytes: number
}

/** Statistics returned after a successful store commit. */
export interface IndexStats {
  readonly chunks: number
  readonly files: number
  readonly totalLines: number
  readonly byteSize: number
}

/** Persisted statistics and diagnostics for one index generation. */
export interface IndexStatus extends IndexStats {
  readonly model: string
  readonly lastIndex: number
  readonly validationErrors: readonly ChunkValidationError[]
  readonly diagnostics: readonly IndexDiagnostic[]
  /** Devices that last computed embeddings for this index. */
  readonly devices: IndexDevices
}

/** Result of one project with the raw scores that make it comparable to other projects. */
export interface ProjectSearchResult extends SearchResult {
  readonly channels: ChannelScores
}

/** Result of a search operation, including any chunk line validation errors encountered. */
export interface SearchResponse {
  /** Configured name and full identity of the Dense model. */
  readonly dense: { readonly model: string; readonly identity: string }
  readonly results: readonly ProjectSearchResult[]
  readonly validationErrors: readonly ChunkValidationError[]
}

/** One batch of `(chunk, embedding)` pairs handed to `IndexStore.persistIndex`. */
export type ChunkBatch = ReadonlyArray<readonly [StoredChunk, Embedding, SparseVector]>

/** Input handed to `IndexStore.persistIndex` — a stream of batches plus the identifier index. */
export interface PersistIndexInput<E = never> {
  /** Dense model identity captured before inference, including any external artifact. */
  readonly model?: string
  /** Stream of chunk/embedding batches. Drained lazily; each batch is persisted as it arrives. */
  readonly chunks: Stream.Stream<ChunkBatch, E>
  /** Identifier index for the five-channel hybrid retrieval. */
  readonly identifierIndex: IdentifierIndexMaps
  /** Complete BM25 index for retained and newly processed chunks. */
  readonly bm25Index: Bm25Index
  /** Source observations committed atomically with this index snapshot. */
  readonly files: readonly FileManifestEntry[]
  /** Vector dimensions recorded even when the index contains no chunks. */
  readonly dims: number
  /** Vector storage dtype recorded even when the index contains no chunks. */
  readonly dtype: EmbeddingDtype
  /** Resolved composite token limit used to create the persisted chunks. */
  readonly chunkTokens: number
  /** Versioned sparse contract committed atomically with all sparse postings. */
  readonly sparseContract: SparseContract
  /** Static query-IDF table paired with the sparse contract. */
  readonly sparseIdf: readonly SparseTerm[]
  /** Non-fatal parser and skipped-chunk diagnostics committed with this snapshot. */
  readonly diagnostics?: readonly IndexDiagnostic[]
  /** Devices to record, read after `chunks` is drained because models may load during the stream. */
  readonly devices?: Effect.Effect<IndexDevices>
}

/** Contracts and file observations from a single committed index. */
export interface IndexManifest {
  readonly meta: IndexMeta
  readonly files: readonly FileManifestEntry[]
  readonly sparseContract: SparseContract
}

/** Committed index data used to plan an incremental refresh. */
export interface IndexSnapshot extends SearchData, IndexManifest {
  readonly entries: readonly ChunkEntry[]
  readonly sparseIdf: readonly SparseTerm[]
}

/** Exact persisted range requested for lazy source hydration. */
export interface SourceRequest {
  readonly file: string
  readonly startLine: number
  readonly endLine: number
  readonly startOffset: number
  readonly endOffset: number
  readonly contentHash: string
  readonly contextLines: number
}

/** Source text and context loaded after ranking selects a result. */
export interface SourceContent {
  readonly text: string
  readonly contextBefore: string | null
  readonly contextAfter: string | null
}

/**
 * Port for the embeddings and chunk boundaries shared by all projects of a user. The cache only
 * saves time: `load` and `save` never fail, and a missing or locked cache behaves like an empty
 * one.
 */
export class EmbeddingCache extends Context.Service<
  EmbeddingCache,
  {
    /** Find encoded entries by the keys from `src/lib/*-cache.ts`. Unknown keys are left out. */
    readonly load: (keys: readonly string[]) => Effect.Effect<ReadonlyMap<string, Uint8Array>>
    /** Add encoded entries. Existing keys keep their value. */
    readonly save: (entries: readonly (readonly [string, Uint8Array])[]) => Effect.Effect<void>
    /** Remove all entries of all projects. Returns whether there was anything to remove. */
    readonly clear: Effect.Effect<boolean, StoreError>
  }
>()("EmbeddingCache") {}

/** Port for persisting chunks and embeddings and querying the index. */
export class IndexStore extends Context.Service<
  IndexStore,
  {
    /**
     * Persist a complete index by draining chunk/embedding batches inside one adapter-owned
     * transaction. Any failure preserves the previous committed snapshot. Returns final stats.
     */
    readonly persistIndex: <E>(
      input: PersistIndexInput<E>,
    ) => Effect.Effect<IndexStats, StoreError | DiskFullError | E>
    /** Load all index data needed for hybrid search (chunks + vectors + BM25 + identifiers). */
    readonly loadSearchData: Effect.Effect<
      SearchData,
      StoreError | NoIndexError | DtypeMismatchError | VectorDecodeError
    >
    /** Rank active chunks through SQLite vector search without loading vectors into JavaScript. */
    readonly searchDense: (
      embedding: Embedding,
    ) => Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError | VectorDecodeError>
    /** Rank active chunks by exact sparse inner product over indexed token postings. */
    readonly searchSparse: (
      query: SparseQuery,
    ) => Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError>
    /** Load and verify source text for one selected chunk. */
    readonly loadSource: (request: SourceRequest) => Effect.Effect<SourceContent, StoreError>
    /** Return status from the same commit when its manifest matches the scan. */
    readonly getFreshStatus: (
      matches: (manifest: IndexManifest) => boolean,
    ) => Effect.Effect<Option.Option<IndexStatus>, StoreError>
    /** Load the committed snapshot without comparing it to current config. */
    readonly loadIndexSnapshot: Effect.Effect<Option.Option<IndexSnapshot>, StoreError>
    /** Return index statistics: chunk/file counts, model, last index time, etc. */
    readonly getStatus: Effect.Effect<IndexStatus, StoreError>
    /** Delete all index data (chunks + vectors) and return what was freed. */
    readonly reset: Effect.Effect<ResetResult, StoreError | DiskFullError>
  }
>()("IndexStore") {}

// === Clipboard Port ===

/** Port for copying text to the system clipboard. */
export class Clipboard extends Context.Service<
  Clipboard,
  {
    /** Copy text to the active system clipboard. */
    readonly copy: (text: string) => Effect.Effect<void, ClipboardError>
  }
>()("Clipboard") {}

// === QueryAliasStore Port ===

/** Port for persisting named query aliases in `.pix/aliases.json`. */
export class QueryAliasStore extends Context.Service<
  QueryAliasStore,
  {
    /** Save or replace a query alias. */
    readonly save: (
      name: string,
      query: string | undefined,
      options: QueryAliasOptions,
    ) => Effect.Effect<QueryAlias, AliasStoreError | AliasValidationError>
    /** List all aliases sorted by name. */
    readonly list: Effect.Effect<readonly QueryAlias[], AliasStoreError>
    /** Load a query alias by name. */
    readonly get: (
      name: string,
    ) => Effect.Effect<QueryAlias, AliasStoreError | AliasValidationError | AliasNotFoundError>
    /** Remove a query alias by name. */
    readonly remove: (
      name: string,
    ) => Effect.Effect<void, AliasStoreError | AliasValidationError | AliasNotFoundError>
  }
>()("QueryAliasStore") {}

// === Display Port ===

/** Severity level for log messages */
export type DisplaySeverity = "info" | "success" | "warn" | "error"

/** Options for the progress bar method */
export type DisplayProgressOptions = {
  readonly message: string
  readonly max: number
  readonly style?: "light" | "heavy" | "block"
  readonly size?: number
  readonly indicator?: "dots" | "timer"
  readonly stopMessage?: string
}

/** Payload for updateInteractive — plain string updates text, object adds position control */
export type DisplayUpdatePayload =
  | string
  | {
      readonly message: string
      readonly advanceBy?: never
      readonly setTo?: never
      readonly setToPercent?: never
    }
  | {
      readonly message: string
      readonly advanceBy: number
      readonly setTo?: never
      readonly setToPercent?: never
    }
  | {
      readonly message: string
      readonly setToPercent: number
      readonly advanceBy?: never
      readonly setTo?: never
    }
  | {
      readonly message: string
      readonly setTo: number
      readonly advanceBy?: never
      readonly setToPercent?: never
    }

/** Option for the select method — a labeled value the user can choose. */
export interface SelectOption<T> {
  readonly value: T
  readonly label: string
}

/** Display service — abstracts CLI output behind structured methods */
export interface DisplayService {
  readonly intro: (title: string) => Effect.Effect<void>
  readonly outro: (message: string) => Effect.Effect<void>
  readonly log: (message: string, severity: DisplaySeverity) => Effect.Effect<void>
  readonly note: (content: string, title?: string) => Effect.Effect<void>
  readonly text: (message: string) => Effect.Effect<void>
  readonly table: (
    header: readonly string[],
    rows: readonly (readonly string[])[],
  ) => Effect.Effect<void>
  readonly spinner: <A, E, R>(
    message: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly progress: <A, E, R>(
    opts: DisplayProgressOptions,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly updateInteractive: (payload: DisplayUpdatePayload) => Effect.Effect<void>
  /**
   * Interactive single-select prompt. Returns the selected option's value as a string; clack
   * symbol-cancel is reported as an `InteractiveError` failure.
   */
  readonly select: (
    message: string,
    options: ReadonlyArray<SelectOption<string>>,
    defaultValue?: string,
  ) => Effect.Effect<string, InteractiveError>
  readonly json: (data: unknown) => Effect.Effect<void>
}

/** Port for all CLI output — human interactive, JSON, and file audit trail. */
export class Display extends Context.Service<Display, DisplayService>()("Display") {}

/** Background process that keeps llama.cpp models loaded for all pix processes of the user. */
export class ModelServer extends Context.Service<
  ModelServer,
  {
    /** Loaded models, or null when no server runs. */
    readonly status: Effect.Effect<ModelServerStatus | null>
    /** Stop the server and return its last state, or null when no server ran. */
    readonly stop: Effect.Effect<ModelServerStatus | null>
    /** Host the models in this process until none is in use. */
    readonly run: Effect.Effect<void, StoreError>
  }
>()("ModelServer") {}

/** Port for searching another project without leaving the current one. */
export class ProjectSearch extends Context.Service<
  ProjectSearch,
  {
    /** Refresh and search the project at `root`. */
    readonly search: (
      root: string,
      request: QueryRequest,
    ) => Effect.Effect<ProjectQueryResponse, ProjectSearchError>
  }
>()("ProjectSearch") {}

/** Project that contains a directory the user named. */
interface ResolvedProject {
  readonly root: string
  /** The named directory inside the project with `/` separators. Empty for the whole project. */
  readonly directory: string
}

/** Port for the projects of the user that pix has indexed. */
export class ProjectRegistry extends Context.Service<
  ProjectRegistry,
  {
    /** Remember the current project. Failures are ignored, because indexing does not depend on it. */
    readonly register: Effect.Effect<void>
    /** Known projects that still have a `.pix` directory, ordered by name and path. */
    readonly list: Effect.Effect<readonly RegisteredProject[]>
    /**
     * Find a project by its directory or name. A directory that the Git rules of its project
     * exclude is a project of its own. `DIRECTORY/*` finds all Git repositories in a directory,
     * which can be none. Paths are relative to `base`, by default the start directory.
     */
    readonly resolve: (
      directoryOrName: string,
      base?: string,
    ) => Effect.Effect<readonly ResolvedProject[], StoreError>
    /** Give the current project another name. */
    readonly rename: (name: string) => Effect.Effect<RegisteredProject, StoreError>
  }
>()("ProjectRegistry") {}
