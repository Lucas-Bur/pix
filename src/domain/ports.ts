import { Context, Effect, Option } from "effect"

import type { Chunk, Embedding } from "./chunk.js"
import type { Config } from "./config.js"
import type { ChannelDevice, IndexDevices } from "./device.js"
import type { IndexDiagnostic } from "./diagnostics.js"
import type {
  AllConfigErrors,
  ClipboardError,
  AliasNotFoundError,
  AliasStoreError,
  AliasValidationError,
  ChunkValidationError,
  ConfigError,
  DiskFullError,
  InteractiveError,
  NoIndexError,
  ParserError,
  ProjectSearchError,
  StoreError,
  ModelLoadError,
  InferenceError,
  TokenLimitError,
  AllProcessorErrors,
  ExtractionFailed,
  UnreadableFile,
  UnreadableDatabaseError,
  VectorDecodeError,
} from "./errors.js"
import type { IdentifierIndexMaps } from "./identifier-index.js"
import type { Identifier } from "./identifier.js"
import type { FileModule, ImportNameIndex } from "./import-names.js"
import type {
  FileManifestEntry,
  FileObservation,
  IndexContract,
  IndexMeta,
  StoredChunk,
} from "./index-data.js"
import type { ModelServerStatus } from "./model-server.js"
import type { LanguageName, ParserName } from "./parsers.js"
import type { RegisteredProject } from "./project.js"
import type { QueryAlias } from "./query-alias.js"
import type {
  EnclosingDeclaration,
  LineRange,
  ProjectQueryResponse,
  QueryRequest,
  SavedQueryOptions,
} from "./query.js"
import type { ExcludedRepositories } from "./repositories.js"
import type {
  IndexInspection,
  LlamaServerInspection,
  ModelInspection,
  ParserState,
  PdfParserInspection,
  RuntimeInspection,
  UserDirectoryInspection,
  WriteFailure,
} from "./setup.js"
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

/** Port for reading/writing `.pix/config.json`. */
export class ConfigStore extends Context.Service<
  ConfigStore,
  {
    /** Read the config. Defaults fill missing fields. */
    readonly readConfig: Effect.Effect<Config, AllConfigErrors>
    readonly writeConfig: (config: Config) => Effect.Effect<void, ConfigError | DiskFullError>
    readonly configExists: Effect.Effect<boolean>
  }
>()("ConfigStore") {}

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

/** Text of a file, and the hash that tells whether the file changed. */
export interface ExtractedText {
  /** For a PDF, its pages as Markdown with `PAGE_BREAK` between them. */
  readonly text: string
  /** Hash of the text, or of the bytes when extracting the text is slow. */
  readonly contentHash: string
}

/** Port for extracting text content from files. */
export class ContentExtractor extends Context.Service<
  ContentExtractor,
  {
    /**
     * Extract text from a file. Returns `known` without another extraction when the bytes of a PDF
     * still have its hash.
     */
    readonly extract: (
      file: string,
      known?: ExtractedText,
    ) => Effect.Effect<ExtractedText, AllProcessorErrors>
  }
>()("ContentExtractor") {}

// === PdfParser Port ===

/** Port for the PDF parser that the user can install. */
export class PdfParser extends Context.Service<
  PdfParser,
  {
    /** Read the text of all pages as Markdown. A page without text is an empty string. */
    readonly parse: (
      file: string,
      bytes: Uint8Array,
    ) => Effect.Effect<readonly string[], UnreadableFile | ExtractionFailed>
  }
>()("PdfParser") {}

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
    /** Split text into chunks within the token limit. The file path selects the parser. */
    readonly chunkText: (
      text: string,
      file: string,
      options: ChunkingOptions,
    ) => Effect.Effect<readonly Chunk[], ModelLoadError | InferenceError | TokenLimitError>
  }
>()("Chunker") {}

// === IdentifierExtractor Port ===

/** Port for the declarations and imports in source files. */
export class IdentifierExtractor extends Context.Service<
  IdentifierExtractor,
  {
    /**
     * Extract the names that a file declares (functions, types, values) via the language's
     * tree-sitter grammar. `file` selects the grammar; files without one return []. `text` is the
     * complete file and `chunks` are its chunks, because a chunk alone may not be valid code. The
     * `chunkIndex` of a result is the position in `chunks`. Tree-sitter also returns a tree for
     * malformed input, so this never fails.
     */
    readonly extractIdentifiers: (
      file: string,
      text: string,
      chunks: readonly Chunk[],
    ) => Effect.Effect<readonly Identifier[]>
    /**
     * List the imports of a TypeScript, JavaScript, Python, or Rust file, and the package name of a
     * `package.json`. Other files have neither. Which files the imports mean depends on the
     * project, so that is not decided here.
     */
    readonly extractModule: (file: string, text: string) => Effect.Effect<FileModule>
    /**
     * Find the smallest named declaration around each line range of a file. A declaration that has
     * no lines besides the range only counts with `orEqual`, and files without a grammar have none.
     * `text` is the complete file.
     */
    readonly enclosingDeclarations: (
      file: string,
      text: string,
      ranges: readonly LineRange[],
      orEqual?: boolean,
    ) => Effect.Effect<readonly Option.Option<EnclosingDeclaration>[]>
  }
>()("IdentifierExtractor") {}

// === Embedder Port ===

/** Token limit of an embedding model. */
export interface EmbeddingLimits {
  /** Model identifier used for diagnostics. */
  readonly model: string
  /** Largest input including special tokens. */
  readonly maxInputTokens: number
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
    ) => Effect.Effect<readonly Embedding[], ModelLoadError | InferenceError | TokenLimitError>
    /** Device that runs the model, or `undefined` while a lazily loaded runtime has not started. */
    readonly getDevice: Effect.Effect<ChannelDevice | undefined>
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
    /** Load and hash-verify the complete static query-IDF table for index persistence. */
    readonly loadIdf: Effect.Effect<readonly SparseTerm[], ModelLoadError>
    /** Tokenize a query for SQLite's persisted static IDF lookup. */
    readonly tokenizeQuery: (
      text: string,
    ) => Effect.Effect<SparseQuery, ModelLoadError | InferenceError>
  }
>()("SparseEmbedder") {}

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

/** A file scored as a whole. Its score counts for every chunk of the file. */
export interface RankedFile {
  readonly file: string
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
  readonly page?: number | undefined
}

/** Text of a file that is not readable as text, such as a PDF. */
export interface DocumentText {
  readonly file: string
  readonly text: string
}

/** Dense vector of the path and the start of a file. */
export interface FileVector {
  readonly file: string
  /** Hash of the embedded text. */
  readonly contentHash: string
  readonly vector: Float32Array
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
  /** Names under which the files of the project import each other. */
  readonly importNames: ImportNameIndex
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

/** Result of a search operation, including any chunk line validation errors encountered. */
export type SearchResponse = Pick<
  ProjectQueryResponse,
  "dense" | "weights" | "results" | "validationErrors"
>

/** Input for `IndexStore.persistIndex`: a complete index and the contract it was built with. */
export interface PersistIndexInput extends IndexContract {
  /** Chunks with their vectors, in the order that BM25 and identifier indexes refer to. */
  readonly chunks: readonly (readonly [StoredChunk, Embedding, SparseVector])[]
  /** One vector for every file that has chunks. */
  readonly fileVectors: readonly FileVector[]
  /** Texts of all files whose chunks have pages. */
  readonly documentTexts: readonly DocumentText[]
  /** Identifier index for the five-channel hybrid retrieval. */
  readonly identifierIndex: IdentifierIndexMaps
  /** Complete BM25 index for retained and newly processed chunks. */
  readonly bm25Index: Bm25Index
  /** Names under which `files` import each other. */
  readonly importNames: ImportNameIndex
  /** Source observations committed atomically with this index snapshot. */
  readonly files: readonly FileManifestEntry[]
  /** Static query-IDF table paired with the sparse contract. */
  readonly sparseIdf: readonly SparseTerm[]
  /** Non-fatal parser and skipped-chunk diagnostics committed with this snapshot. */
  readonly diagnostics?: readonly IndexDiagnostic[]
  /** Devices that computed the vectors. */
  readonly devices?: IndexDevices
}

/** Contracts and file observations from a single committed index. */
export interface IndexManifest {
  readonly meta: IndexMeta
  readonly files: readonly FileObservation[]
  readonly sparseContract: SparseContract
}

/** Committed index data used to plan an incremental refresh. */
export interface IndexSnapshot extends SearchData, IndexManifest {
  readonly files: readonly FileManifestEntry[]
  readonly entries: readonly ChunkEntry[]
  readonly fileVectors: readonly FileVector[]
  readonly documentTexts: readonly DocumentText[]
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
  readonly page?: number | undefined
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
     * Replace the index in one transaction. Any failure preserves the previous committed snapshot.
     * Returns final stats.
     */
    readonly persistIndex: (
      input: PersistIndexInput,
    ) => Effect.Effect<IndexStats, StoreError | DiskFullError>
    /** Load all index data needed for hybrid search (chunks + vectors + BM25 + identifiers). */
    readonly loadSearchData: Effect.Effect<
      SearchData,
      StoreError | NoIndexError | VectorDecodeError
    >
    /** Rank active chunks through SQLite vector search without loading vectors into JavaScript. */
    readonly searchDense: (
      embedding: Embedding,
    ) => Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError | VectorDecodeError>
    /** Find the files whose vectors are closest to the query, best first. */
    readonly searchFiles: (
      embedding: Embedding,
      limit: number,
    ) => Effect.Effect<readonly RankedFile[], StoreError | NoIndexError | VectorDecodeError>
    /** Rank active chunks by exact sparse inner product over indexed token postings. */
    readonly searchSparse: (
      query: SparseQuery,
    ) => Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError>
    /** Load and verify source text for one selected chunk. */
    /** Load the Dense vectors of the chunks of one file, in the order of the file. */
    readonly loadVectors: (file: string) => Effect.Effect<readonly Embedding[], StoreError>
    readonly loadSource: (request: SourceRequest) => Effect.Effect<SourceContent, StoreError>
    /** Return status from the same commit when its manifest matches the scan. */
    readonly getFreshStatus: (
      matches: (manifest: IndexManifest) => boolean,
    ) => Effect.Effect<Option.Option<IndexStatus>, StoreError>
    /**
     * Load the committed snapshot, whatever contract it has. A new worktree starts from the index
     * of the main checkout instead when that one fits the contract.
     */
    readonly loadIndexSnapshot: (
      contract: IndexContract,
    ) => Effect.Effect<Option.Option<IndexSnapshot>, StoreError>
    /** Return index statistics: chunk/file counts, model, last index time, etc. */
    readonly getStatus: Effect.Effect<IndexStatus, StoreError>
    /**
     * Delete all index data (chunks + vectors) and return what was freed. In the main checkout this
     * includes the copy that new worktrees start from.
     */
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
      options: SavedQueryOptions,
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
  /** Message with a severity. The event log contains `logged` instead, if it is given. */
  readonly log: (message: string, severity: DisplaySeverity, logged?: string) => Effect.Effect<void>
  readonly note: (content: string, title?: string) => Effect.Effect<void>
  /** Plain text. The event log contains only `logged`, because the text can have source text. */
  readonly text: (message: string, logged?: string) => Effect.Effect<void>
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
  /** Interactive prompt for any number of options. `selected` is checked at the start. */
  readonly multiSelect: (
    message: string,
    options: ReadonlyArray<SelectOption<string>>,
    selected: readonly string[],
  ) => Effect.Effect<readonly string[], InteractiveError>
  readonly json: (data: unknown) => Effect.Effect<void>
}

/** Port for all CLI output — human interactive, JSON, and file audit trail. */
export class Display extends Context.Service<Display, DisplayService>()("Display") {}

/** Port for the parsers that the user installed for all projects. */
export class ParserStore extends Context.Service<
  ParserStore,
  {
    /** Parsers that the user installed, without loading them. */
    readonly installed: Effect.Effect<ReadonlySet<ParserName>>
    /** Those of the given parsers that are installed and load on this system. */
    readonly usable: (names: Iterable<ParserName>) => Effect.Effect<ReadonlySet<ParserName>>
    /** Download a parser. Returns false when a usable one was already installed. */
    readonly install: (name: ParserName) => Effect.Effect<boolean, ParserError>
    /** Delete all versions of a parser. Returns false when there was none. */
    readonly remove: (name: ParserName) => Effect.Effect<boolean, ParserError>
  }
>()("ParserStore") {}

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
     * Find the projects a name can mean. In a linked worktree, a project of its own repository
     * means the one in this worktree.
     */
    readonly find: (name: string) => Effect.Effect<readonly RegisteredProject[]>
    /**
     * Find a project by its directory or name. A directory that the Git rules of its project
     * exclude is a project of its own. `DIRECTORY/*` finds all Git repositories in a directory,
     * which can be none. Paths are relative to `base`, by default the start directory.
     */
    readonly resolve: (
      directoryOrName: string,
      base?: string,
    ) => Effect.Effect<readonly ResolvedProject[], StoreError>
    /** Root of the Git checkout that contains a directory. */
    readonly checkoutOf: (directory: string) => Effect.Effect<string | undefined>
    /** Give the current project another name. */
    readonly rename: (name: string) => Effect.Effect<RegisteredProject, StoreError>
  }
>()("ProjectRegistry") {}

// === Query Log Port ===

/** Port for the local record of queries, which shows how agents and users search and what they get. */
export class QueryLog extends Context.Service<
  QueryLog,
  {
    /** Add one query. Failures are ignored, because a search does not depend on the log. */
    readonly append: (entry: object) => Effect.Effect<void>
  }
>()("QueryLog") {}

// === Setup Inspector Port ===

/**
 * Port for looking at everything pix needs to run. No operation downloads, starts a model, or
 * creates or changes a file.
 */
export class SetupInspector extends Context.Service<
  SetupInspector,
  {
    readonly runtime: Effect.Effect<RuntimeInspection>
    readonly pdfParser: Effect.Effect<PdfParserInspection>
    /** Load each parser like a refresh does. */
    readonly parsers: (
      names: Iterable<LanguageName>,
    ) => Effect.Effect<ReadonlyMap<LanguageName, ParserState>>
    /** Nothing means that pix downloads one. Fails on systems without a download. */
    readonly llamaServer: Effect.Effect<Option.Option<LlamaServerInspection>, StoreError>
    /** Nothing means that pix cannot run this model itself. */
    readonly model: (name: string) => Effect.Effect<Option.Option<ModelInspection>>
    /** Check that a server of the user offers a model. */
    readonly servedModel: (url: string, model: string) => Effect.Effect<void, ModelLoadError>
    /** Check that a server of the user answers. */
    readonly server: (url: string) => Effect.Effect<void, ModelLoadError>
    /** Check that pix reaches a server on this machine. */
    readonly localConnections: Effect.Effect<void, StoreError>
    /** Nothing means that the project has no index. */
    readonly index: Effect.Effect<Option.Option<IndexInspection>, UnreadableDatabaseError>
    /** Why pix cannot write the index of the current project. */
    readonly projectDirectory: Effect.Effect<Option.Option<WriteFailure>>
    /** Path of the embedding cache, or nothing when it is off. */
    readonly embeddingCache: Effect.Effect<Option.Option<string>, UnreadableDatabaseError>
    /** Whether pix processes share their models through the background model server. */
    readonly sharesModels: Effect.Effect<boolean>
    readonly modelDirectory: Effect.Effect<UserDirectoryInspection>
    /** Directories for parsers, the embedding cache, the project list, and the query log. */
    readonly otherDirectories: Effect.Effect<readonly UserDirectoryInspection[]>
  }
>()("SetupInspector") {}
