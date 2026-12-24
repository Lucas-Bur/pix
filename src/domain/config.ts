import { Schema } from "effect"

import { DEFAULT_LLAMA_EMBEDDING_MODEL, DEFAULT_LLAMA_SERVER } from "./llama-models.js"

/** `auto` lets llama.cpp use a GPU. */
const DeviceSchema = Schema.Literals(["auto", "cpu"])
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
  /** False keeps the other settings for later but skips the reranker. */
  enabled: Schema.optionalKey(Schema.Boolean),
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
  batchSize: PositiveInt,
  llamaServer: LlamaServerConfigSchema,
})

const SparseEmbedderConfigSchema = Schema.Struct({
  device: DeviceSchema,
  batchSize: PositiveInt,
})

/** Available SQLite vector scan strategies. */
const VectorSearchModeSchema = Schema.Literals(["exact", "auto", "turboquant"])

const VectorSearchConfigSchema = Schema.Struct({
  mode: VectorSearchModeSchema,
  turboQuantThreshold: Schema.Finite,
})

const PathWeightSchema = Schema.Struct({
  /** Gitignore-style patterns. Unlike in `ignoredPaths`, upper and lower case differ. */
  paths: Schema.Array(Schema.String),
  /** Factor for the fused score. Zero is not allowed, because it would hide files. */
  weight: Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1)),
})

const TestFilesSchema = Schema.Struct({
  /** Whether test files rank a little lower than other files. */
  lower: Schema.Boolean,
  /** Patterns of the project in addition to `TEST_PATHS`, with the rules of `pathWeights`. */
  paths: Schema.Array(Schema.String),
})

/** Common test folders and file names. A new pattern must not match production code. */
const TEST_PATHS: readonly string[] = [
  "test/",
  "tests/",
  "__tests__/",
  "__mocks__/",
  "__snapshots__/",
  "e2e/",
  "cypress/",
  "testdata/",
  "**/src/*Test/",
  "*.Test/",
  "*Tests/",
  "*.test.*",
  "*.test-d.ts",
  "*.spec.[jt]s",
  "*.spec.[jt]sx",
  "*.spec.[cm][jt]s",
  "*.cy.[jt]s",
  "*.cy.[jt]sx",
  "*.e2e.[jt]s",
  "*.e2e-spec.[jt]s",
  "test_*.py",
  "test_*.[ch]",
  "test_*.cc",
  "test_*.cpp",
  "*_test.*",
  "*_unittest.*",
  // The folder alone can hold specifications.
  "*_spec.rb",
  "*_spec.lua",
  "**/spec/**/*.rb",
  "conftest.py",
  "test.rs",
  "tests.rs",
  "tests.py",
  "*Test.*",
  "*Tests.*",
  "*Spec.groovy",
  "*Spec.scala",
  "*[a-z0-9]IT.*",
]

/** Factor for test files, measured in benchmarks/BASELINE.md. */
const TEST_FILE_WEIGHT = 0.9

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
  /** Rank some files lower at query time. The last matching entry decides, no match means 1. */
  pathWeights: Schema.Array(PathWeightSchema),
  testFiles: TestFilesSchema,
})

/** Domain config type inferred from ConfigSchema. */
export type Config = typeof ConfigSchema.Type

/** Dense model identity shared by index metadata, query compatibility and vector caches. */
export const denseModelIdentity = ({ model, llamaServer }: Config["embedder"]): string =>
  `llama.cpp:${JSON.stringify([model, llamaServer.artifact, llamaServer.dimensions])}`

/** Name of the model in a `denseModelIdentity`, without its runtime details. */
export const denseModelName = (identity: string): string =>
  /^llama\.cpp:\["([^"]+)"/u.exec(identity)?.[1] ?? identity

/** Dense process configuration, including runtime details that do not alter cached vectors. */
export const denseSettingsIdentity = (embedder: Config["embedder"]): string =>
  JSON.stringify([
    denseModelIdentity(embedder),
    embedder.device,
    embedder.batchSize,
    embedder.llamaServer.url,
    embedder.llamaServer.managed,
    embedder.llamaServer.maxInputTokens,
    embedder.llamaServer.queryPrefix ?? "",
  ])

/** Dense settings for a llama.cpp preset. */
export const llamaEmbedder = (
  model: string,
  llamaServer: Config["embedder"]["llamaServer"],
): Config["embedder"] => ({ model, device: "auto", batchSize: 4, llamaServer })

/** Settings of a new project. */
export const DEFAULT_CONFIG: Config = {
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
  embedder: llamaEmbedder(DEFAULT_LLAMA_EMBEDDING_MODEL, DEFAULT_LLAMA_SERVER),
  // The adapter sends the chunks of a batch as concurrent requests.
  sparseEmbedder: { device: "auto", batchSize: 8 },
  vectorSearch: {
    mode: "exact",
    turboQuantThreshold: 50_000,
  },
  pathWeights: [],
  // Lowering test files moved answers in production code up, but also answers in tests down, see
  // benchmarks/BASELINE.md.
  testFiles: { lower: false, paths: [] },
}

/** All path weights of a query. The entries of the user come last, because the last match decides. */
export const activePathWeights = ({
  testFiles,
  pathWeights,
}: Pick<Config, "testFiles" | "pathWeights">): Config["pathWeights"] =>
  testFiles.lower
    ? [{ paths: [...TEST_PATHS, ...testFiles.paths], weight: TEST_FILE_WEIGHT }, ...pathWeights]
    : pathWeights

/** Settings of the reranker when it is switched on. */
export const activeReranker = ({ reranker }: Pick<Config, "reranker">): Config["reranker"] =>
  reranker?.enabled === false ? undefined : reranker
