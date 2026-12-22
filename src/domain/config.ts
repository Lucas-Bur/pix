import { Schema } from "effect"

import { EmbeddingDtypeSchema } from "./dtype.js"
import { DEFAULT_LLAMA_EMBEDDING_MODEL, DEFAULT_LLAMA_SERVER } from "./llama-models.js"
import { SavedQueryOptionsSchema } from "./query.js"
import {
  LLAMA_SPARSE_DOCUMENT_MODEL,
  LLAMA_SPARSE_DOCUMENT_REVISION,
  SPARSE_DOCUMENT_MODEL,
  SPARSE_DOCUMENT_REVISION,
  SPARSE_IDF_CONTENT_HASH,
  SPARSE_QUERY_MODEL,
  SPARSE_QUERY_REVISION,
} from "./sparse.js"

const DeviceSchema = Schema.Literals(["auto", "cpu", "cuda", "dml", "coreml", "webgpu", "wasm"])
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

/** Regular expression source, checked while the config is read. */
const RegExpSourceSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    try {
      new RegExp(value)
      return true
    } catch {
      return "Expected a valid regular expression"
    }
  }),
)

/** Origin of a local llama-server, without the /v1 API prefix. */
export const LocalLlamaUrlSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value)
    return (
      (url !== null &&
        ["http://127.0.0.1", "http://localhost", "http://[::1]"].includes(
          `${url.protocol}//${url.hostname}`,
        ) &&
        url.href === `${url.origin}/`) ||
      "Expected a loopback HTTP origin such as http://127.0.0.1:8080"
    )
  }),
)

/** Size of a shortlist sent to the optional reranker. */
export const RerankCandidatesSchema = PositiveInt.check(Schema.isLessThanOrEqualTo(100))

const LlamaServerConfigSchema = Schema.Struct({
  /** Whether pix owns the server process. Old presets at the default URL are managed. */
  managed: Schema.optionalKey(Schema.Boolean),
  url: LocalLlamaUrlSchema,
  /** Stable identifier for the exact GGUF and pooling settings, changed when either changes. */
  artifact: Schema.NonEmptyString,
  /** Full dimension returned by the server's embedding endpoint. */
  dimensions: PositiveInt,
  /** Per-input limit including special tokens, within the server's context and microbatch. */
  maxInputTokens: PositiveInt,
  /** Optional task instruction prepended only to search queries. */
  queryPrefix: Schema.optionalKey(Schema.String),
})

const RerankerConfigSchema = Schema.Struct({
  /** Whether pix owns the rank-pooling server. Old settings at the default URL are managed. */
  managed: Schema.optionalKey(Schema.Boolean),
  /** Origin of a local llama-server started in rank-pooling mode. */
  url: LocalLlamaUrlSchema,
  /** Number of hybrid candidates reranked after path filtering. */
  candidates: RerankCandidatesSchema,
})

const EmbedderConfigSchema = Schema.Struct({
  model: Schema.String,
  device: DeviceSchema,
  dtype: EmbeddingDtypeSchema,
  batchSize: Schema.Finite,
  /** Select the local llama.cpp backend when present. */
  llamaServer: Schema.optionalKey(LlamaServerConfigSchema),
})

const SparseEmbedderConfigSchema = Schema.Struct({
  model: Schema.String,
  modelRevision: Schema.String,
  queryModel: Schema.String,
  queryRevision: Schema.String,
  idfContentHash: Schema.String,
  device: DeviceSchema,
  batchSize: PositiveInt,
})

/** Available SQLite vector scan strategies. */
const VectorSearchModeSchema = Schema.Literals(["exact", "auto", "turboquant"])

const VectorSearchConfigSchema = Schema.Struct({
  mode: VectorSearchModeSchema,
  turboQuantThreshold: Schema.Finite,
})

/**
 * Runtime schema for persisted project configuration. Defines the structure and validation rules
 * for `.pix/config.json`.
 */
export const ConfigSchema = Schema.Struct({
  chunkTokens: Schema.optional(PositiveInt),
  overlapLines: Schema.Finite,
  chunkConcurrency: Schema.Finite,
  skipExtensions: Schema.Array(Schema.String),
  ignoredPaths: Schema.Array(Schema.String),
  ignoreGitignore: Schema.Boolean,
  /** Case-sensitive regular expressions. A file with a match is left out of the index. */
  secretPatterns: Schema.Array(RegExpSourceSchema),
  /** Larger files are left out of the index. They are mostly generated data. */
  maxFileBytes: PositiveInt,
  embedder: EmbedderConfigSchema,
  /** Enable an optional llama.cpp rank-pooling server when present. */
  reranker: Schema.optionalKey(RerankerConfigSchema),
  sparseEmbedder: SparseEmbedderConfigSchema,
  vectorSearch: VectorSearchConfigSchema,
  /** Used by every query of this project that does not set the option itself. */
  queryDefaults: Schema.optionalKey(SavedQueryOptionsSchema),
})

/** Domain config type inferred from ConfigSchema. */
export type Config = typeof ConfigSchema.Type

/** Dense model identity shared by index metadata, query compatibility and vector caches. */
export const denseModelIdentity = (embedder: Config["embedder"]): string => {
  const server = embedder.llamaServer
  return server
    ? `llama.cpp:${JSON.stringify([embedder.model, server.artifact, server.dimensions])}`
    : embedder.model
}

/** Name of the model in a `denseModelIdentity`, without its runtime details. */
export const denseModelName = (identity: string): string =>
  /^llama\.cpp:\["([^"]+)"/u.exec(identity)?.[1] ?? identity

/** Dense process configuration, including runtime details that do not alter cached vectors. */
export const denseSettingsIdentity = (embedder: Config["embedder"]): string =>
  JSON.stringify([
    denseModelIdentity(embedder),
    embedder.device,
    embedder.dtype,
    embedder.batchSize,
    embedder.llamaServer?.url,
    embedder.llamaServer?.managed,
    embedder.llamaServer?.maxInputTokens,
    embedder.llamaServer?.queryPrefix ?? "",
  ])

/**
 * Settings that run without llama.cpp. They also fill the gaps of a config with its own `embedder`
 * section, so projects created before llama.cpp became the default keep their models.
 */
export const ONNX_CONFIG: Config = {
  overlapLines: 10,
  chunkConcurrency: 8,
  skipExtensions: [],
  ignoredPaths: [
    ".pix",
    "node_modules",
    ".git",
    "dist",
    "build",
    ".next",
    ".vscode",
    "coverage",
    "*-lock.yaml",
    "*-lock.json",
    "*.lock",
    ".vite-hooks",
    ".fallow",
  ],
  ignoreGitignore: false,
  // Only formats that identify a credential on their own. Generic `password = "..."` patterns would
  // drop ordinary source and test files.
  secretPatterns: [
    "-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----",
    "\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b",
    "\\bgh[pousr]_[A-Za-z0-9]{36}",
    "\\bgithub_pat_[A-Za-z0-9_]{82}",
    "\\bglpat-[A-Za-z0-9_-]{20}",
    "\\bxox[abprs]-[A-Za-z0-9-]{10}",
  ],
  maxFileBytes: 1024 * 1024,
  embedder: {
    model: "Xenova/all-MiniLM-L6-v2",
    device: "auto",
    dtype: "fp32",
    batchSize: 16,
  },
  sparseEmbedder: {
    model: SPARSE_DOCUMENT_MODEL,
    modelRevision: SPARSE_DOCUMENT_REVISION,
    queryModel: SPARSE_QUERY_MODEL,
    queryRevision: SPARSE_QUERY_REVISION,
    idfContentHash: SPARSE_IDF_CONTENT_HASH,
    device: "auto",
    batchSize: 2,
  },
  vectorSearch: {
    mode: "exact",
    turboQuantThreshold: 50_000,
  },
}

/** Document encoder settings per Sparse runtime. Both share tokenizer and query weights. */
export const SPARSE_ENCODERS = {
  onnx: {
    model: ONNX_CONFIG.sparseEmbedder.model,
    modelRevision: ONNX_CONFIG.sparseEmbedder.modelRevision,
    batchSize: ONNX_CONFIG.sparseEmbedder.batchSize,
  },
  "llama.cpp": {
    model: LLAMA_SPARSE_DOCUMENT_MODEL,
    modelRevision: LLAMA_SPARSE_DOCUMENT_REVISION,
    // The adapter sends the chunks of a batch as concurrent requests.
    batchSize: 8,
  },
} satisfies Record<string, Partial<Config["sparseEmbedder"]>>

/** Dense settings for a llama.cpp preset. */
export const llamaEmbedder = (
  model: string,
  llamaServer: NonNullable<Config["embedder"]["llamaServer"]>,
): Config["embedder"] => ({
  model,
  device: ONNX_CONFIG.embedder.device,
  dtype: "q8",
  batchSize: 4,
  llamaServer,
})

/** Settings of a new project. Dense and Sparse run on llama.cpp. */
export const DEFAULT_CONFIG: Config = {
  ...ONNX_CONFIG,
  embedder: llamaEmbedder(DEFAULT_LLAMA_EMBEDDING_MODEL, DEFAULT_LLAMA_SERVER),
  sparseEmbedder: { ...ONNX_CONFIG.sparseEmbedder, ...SPARSE_ENCODERS["llama.cpp"] },
}
