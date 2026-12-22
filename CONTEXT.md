# pix — Context

## Glossary

### BM25

Lexical retrieval algorithm scoring chunks by term frequency × inverse document frequency. Corpus statistics (term frequencies, document frequencies, chunk lengths) are pre-built at index time and stored in `.pix/index.db`. Constants: k1=1.5, b=0.75 (standard Okapi BM25).

### BM25 Index

Pre-computed BM25 statistics stored as schema-validated JSON inside `.pix/index.db`: average chunk length, per-term document frequencies, per-chunk term frequencies, per-chunk lengths. Built during `pix index` and deleted on `pix reset`.

### Chunk

A piece of source code produced by the chunker. AST-supported files start with top-level semantic
units, which are greedily packed by composite token count. Parserless or malformed files use a
token-aware line fallback. Stored as one metadata row in `.pix/index.db`; source text remains in the
source file and is loaded only for selected query results. The effective per-chunk limit is the
optional configured `chunkTokens` cap constrained by the active Dense and Sparse `maxInputTokens`.
`overlapLines` applies only to parserless fallback chunks. Chunk IDs use the exact source range.

### ChunkEntry

Raw data loaded from the index and passed to scorers at query time. Contains chunk identity, exact source range, content hash, Dense vector, learned Sparse vector, and file location; no source text or context.

### Config

Runtime configuration stored in `.pix/config.json`. `pix init` also writes `.pix/.gitignore` with `*`,
so all pix-owned state ignores itself without requiring a root `.gitignore` entry. Contains Dense and Sparse model contracts, devices,
input batch sizes, Dense dtype, optional token-aware chunk parameters (`chunkTokens`, parserless
`overlapLines`, concurrency), ignored paths, and skip extensions.
Structurally healed on read: missing fields are filled via deep-merge, from `ONNX_CONFIG` when the file has an `embedder` section and from `DEFAULT_CONFIG` (llama.cpp) otherwise. Coupled rules (model exists in registry, dtype supported by model) are validated against `ModelRegistry`. Unsupported dtypes are auto-healed to the model's `defaultDtype`; unknown models produce `ConfigHealError`.

### Embedder

Component that turns text into vectors. New projects use F2LLM v2 80M (320 dims) on a pix-owned llama-server. ONNX Runtime with `Xenova/all-MiniLM-L6-v2` (384 dims, configurable dtype) remains for projects that name an ONNX model.
Model files live in the model directory. Batch size default: 4 on llama.cpp, 16 on ONNX. Produces `Embedding` values with `dtype` field matching the configured quantization.

An optional `embedder.llamaServer` config selects the system llama-server through the same Dense port.
The server provides pooled vectors and token counts. The deployment config supplies the GGUF
artifact identity, dimensions, and token limit.

`pix config setup` writes project settings for Dense selection, the Sparse runtime, and the optional rank-pooling
reranker. The CLI and MCP share this project ConfigStore. A running MCP process binds its Dense
embedder at startup and reads reranking settings on each query through the same query use case.

### Embedding Cache

Dense and learned Sparse vectors shared by all projects of a user, in `embeddings-1.db` next to the model
directory. Port `EmbeddingCache`, adapter `src/services/embedding-cache.ts`. Keys combine the exact
embedded-text hash with the full Dense or Sparse contract. `pix index` looks up changed chunks and saves new
vectors after every batch. Cache failures never fail a command. The least recently used entries are removed
above 1 GiB. The same file keeps chunk boundaries per source content (`src/lib/chunk-cache.ts`), so a new
worktree skips token counting for known files. `PIX_EMBEDDING_CACHE` selects another file or, with `off`, disables the cache.
`pix cache clear` empties it for all projects. Tests use `:memory:`. See ADR-0027.

### Project Root and Registry

`WorkingDirectoryLive` enters the project before any command layer is built. `findProjectRoot` picks the closest
directory with pix data, never above the Git checkout. In a new worktree, the layout of the main checkout
decides. `pix init` stays in the selected directory. Every index refresh registers the project through the
`ProjectRegistry` port: one JSON file per project in the `projects` folder next to the model directory, with
root, name, repository, and whether it is a linked worktree. `--project NAME` prefers a single main checkout over
its worktrees. See ADR-0029.

### Search Across Projects

`pix query --root` and the MCP `roots` parameter search several projects together. `ProjectRegistry.resolve` finds
each project by directory or name, and all Git repositories in a directory for `DIRECTORY/*`; a directory excluded by the Git rules around it is a project of its own.
`ProjectSearch` runs `pix project query` once per root in its own process. `mergeProjects` fuses the raw channel
scores of all results again, because fused scores only compare chunks of one project. `StartDirectory` is the
directory that relative arguments refer to. See ADR-0030.

### Query Defaults

`queryDefaults` in `.pix/config.json`, written by `pix config query`: roots and query options for every query of the
project. `planQuery` applies them to CLI, alias and MCP requests. Order: request, alias, project defaults, built-in
defaults. Saved roots are relative to the project, roots of a request to `StartDirectory`. The process that
`ProjectSearch` starts for each root ignores the defaults of that project.

### Base Index and Overlay

A linked Git worktree stores only chunks that differ from a base index. The base is an unchanging copy of the
main checkout's index in `<git common dir>/pix/base-<project>.db`. In a bare repository, the first indexed
worktree provides it. Every worktree holds its own hard link `.pix/base.db`, so a newer base never changes an
existing overlay. `base_ref` and `base_chunks` in `.pix/index.db` name the base and its visible chunks. The
IndexStore adapter merges both, no use case knows about it. `findLinkedWorktree` in `src/services/worktree.ts`
reads Git's files without the git executable. Not used with `vectorSearch.mode: turboquant`. See ADR-0028.

### Sparse Embedder

The learned lexical-semantic encoder is required. `SPARSE_MODEL_REGISTRY` names the runtime of each
pinned document model. The ONNX runtime uses the OpenSearch v3 Distill export. Its documents produce variable `(token_id, weight)` vectors through attended max pooling and
`log1p(log1p(relu(value)))`. Queries run only the paired tokenizer; SQLite applies the persisted static
IDF table. Model artifacts live in the model directory. Its document batch size is 2 because logits scale
with batch size × sequence length × the 30,522-token vocabulary. See ADR-0020.

New projects use OpenSearch v2 Mini on llama.cpp (`pix config --sparse llama.cpp`). Pix downloads its safetensors
checkpoint, folds the prediction head into one more BERT layer (`src/lib/sparse/masked-lm-gguf.ts`), and
serves the GGUF from an unmodified llama-server. The adapter weighs only the tokens that occur in the
chunk with `log1p(relu(value))`. Tokenizer and IDF table are the same for both models. See ADR-0024.

### ModelRegistry

Port (`Context.Service` in `src/domain/ports.ts`) for querying embedding model metadata: dimensions, supported dtypes, default dtype, hard input limit, maximum accepted input, and description. `ModelRegistryLive` in `src/services/models.ts` wraps the static `MODEL_REGISTRY` record from `src/domain/models.ts`; test layers can inject a restricted fake registry to exercise coupled-validation edge cases. Two methods: `get(id) → Option<ModelInfo>` and `list() → readonly string[]`. Follows the "two adapters = real seam" principle (live + test).

### ModelInfo

Metadata for a registered embedding model: `id` (HuggingFace ID), `dims`, `dtypes` (supported quantizations), `defaultDtype` (used when healing an unsupported dtype), `hardTokenLimit`, `maxInputTokens` (must not exceed the hard limit), and `description`. Dense entries live in `MODEL_REGISTRY`; pinned learned Sparse document limits live in `SPARSE_MODEL_REGISTRY`, both in `src/domain/models.ts`.

### DeviceDetection

Port (`Context.Service` in `src/domain/ports.ts`) used by the hardware benchmark. `detectAll(model, dtype) → readonly DeviceType[]` tests each device independently. Production adapters load models through `loadFirstAvailableDevice` in `src/services/device-detect.ts`, which tries `cuda → dml → coreml → webgpu → wasm → cpu` for `auto` and loads the model once on the first working device. An explicit Dense device falls back to the CPU; an explicit Sparse device fails. The benchmark probes Sparse devices through `SparseEmbedder.createForDevice()` because Sparse loads a masked-language model.

### Channel Device

Device that computed the embeddings of one channel, plus the preferred devices that failed before it and why. `Embedder.getDevice` and `SparseEmbedder.getDevice` report it once the model is loaded. `pix index` stores both in `index_meta.devices`, so `pix status` can show them without loading a model. A refresh that reuses every vector keeps the stored value. Devices that do not exist on the platform are not reported as fallbacks. On Linux the reason for a CUDA failure names the libraries that `ldd` cannot resolve, because onnxruntime prints them only to native stderr. Managed llama.cpp servers report the backend from their startup log; external servers report `external`.

### Hardware Benchmark

`pix bench` measures cold-start and warm throughput for Dense and learned Sparse embedding separately. Dense
defaults to the detected working devices and batch sizes `1,4,8,16,32,64,96,128`; Sparse probes the same
device priority with safer batch sizes `1,2,4,8`. Repeat `--device DEVICE` to restrict both channels to
specific devices. `--apply` writes both channel recommendations to `.pix/config.json`.

### Config Healing

Two-tier process that runs on every `ConfigStore.readConfig()` call:

1. **Structural heal**: deep-merge user config onto `ONNX_CONFIG` if it has an `embedder` section, else onto `DEFAULT_CONFIG`, then schema-decode. Missing fields are filled from defaults; bad types (`chunkTokens: "two thousand"`) still fail with `ConfigValidationError`. Omitted `chunkTokens` means the active model limits determine chunk size.
2. **Coupled validation**: check `embedder.model` exists in `ModelRegistry` and `embedder.dtype` is in the model's `dtypes`. Unsupported dtype → auto-healed to `defaultDtype` (conflict recorded but not blocking). Unknown model → `ConfigHealError` (unhealable, blocks).

`pix config heal` is the explicit command: returns a `HealPlan`, prompts for each conflict (human mode), writes the resolved config. `--json` mode: auto-applies defaults for healed conflicts, fails with `ConfigHealError` for unhealed conflicts (agent edits config and retries). Only `pix config heal` writes config; other commands call `ConfigStore.readConfig` and heal in memory.

### HealConflict

A field-level conflict found during coupled validation. Shape: `{ field, currentValue, validOptions, reason, healed, healedValue? }`. `healed: true` means auto-resolved with `defaultDtype`; `healed: false` means unhealable (unknown model) — requires human/agent input.

### HealPlan

Result of `ConfigStore.healConfig()`: `{ config, conflicts }`. The `config` has all auto-fixable issues resolved; `conflicts` lists all issues found (both healed and unhealed). The `pix config heal` command uses this to prompt and write.

### ConfigHealError

`Data.TaggedError` raised when config has unhealable coupled conflicts (unknown model). Contains `conflicts` array with `field`, `currentValue`, `validOptions`, `reason` per conflict. Distinct from `ConfigValidationError` (schema decode failure) — config passed schema but failed business rules.

### InteractiveError

`Data.TaggedError` raised when `Display.select` is called without a `defaultValue` in a non-interactive context (`--json` mode). Signals that the agent needs to edit the config file directly and retry.

### ModelMismatchError

`Data.TaggedError` raised at query time when `config.embedder.model` differs from the model recorded in `.pix/index.db`. Prevents silent wrong results when config is changed without re-indexing. Contains `configModel` and `indexModel` for actionable error messages. Re-indexing resolves the mismatch.

### Scanner

Discovers files to index. Walks the project tree via `FileSystem.FileSystem`, applies root and nested
`.gitignore` rules relative to their directories via the `ignore` package, and returns all files.
Deeper rules can override matching parent rules while ignored parent directories remain untraversed.
Extension-based filtering is handled downstream by the ContentExtractor processor map. Configurable
`ignoredPaths` patterns are merged with the root `.gitignore` and `.git/info/exclude`. Always ignores:
`.pix`, `node_modules`, `.git`, `dist`, `build`, `.next`.
Files without a dot in their name are read for two bytes: `#!` marks them as scripts (`isScript`), which are indexed
as plain text. For directories that only Git rules ignore, the scanner checks the directory and its direct children
for a `.git` directory and returns them as `excludedRepositories`. Linked worktrees do not count.

### IndexStore

Owns `.pix/index.db`, which contains active chunks and Float32 Dense embedding BLOBs, learned Sparse metadata/IDF/postings, file observations, BM25, identifier postings, the resolved chunk-token contract, and Effect SQL migration history. All vectors are computed before one short SQLite transaction replaces the index, so inference never holds the write lock. Dense and Sparse inference run at the same time. Editable config and aliases remain files. Changing the resolved chunk-token contract forces all source files through chunking again. File paths are stored and printed relative to the project root, so a copied `.pix` stays reusable in another checkout.

### Core Scope

init, incremental index, self-refreshing query, status, reset, and explicit embedding-cache clearing. No cloud providers or GUI.

### Query Routing

Evidence-based routing adjusts scorer weights before fusion using channel availability, score geometry,
term coverage, pairwise agreement, dense confidence, identifier shape, and explicit query-length bands.
F2LLM and Qwen3 Embedding use constant weights fitted to the model (`resolveRouterConfig`, ADR-0025). For all other Dense models,
named runtime profiles use the evidence router. Compatibility is currently the only matrix-calibrated
profile: short queries (1-2 tokens) boost BM25 and reduce Dense; long queries (8+ tokens) boost Dense and
reduce BM25. The other runtime names temporarily reuse this configuration until the benchmark matrix
provides distinct values.

### Query API

Transport-independent retrieval boundary shared by CLI, saved aliases, and MCP. `QueryRequestSchema`
defines the search text (`query`, the same name as the CLI argument) plus retrieval options; `runQuery()` applies shared defaults, refreshes the index,
runs hybrid retrieval, and applies the character budget. While it checks the index, it already starts
the pix-owned Dense and reranker servers side by side. CLI-only presentation controls such as
`--json` and `--copy` stay outside this API. The CLI renders `QueryResponse`; the MCP adapter returns
the same structured response through a read-only `query` tool. `rank` is the only field that defines
the result order. `score` is the fused score on a rough 0-1 scale. `rerankScore` is present only on
results a reranker scored; it then decides the order, and its scale depends on the reranker model.

### Model Server

Background process (`pix server run`, `src/services/model-server.ts`) that owns the managed llama-server
processes of a user. `acquireLlama` leases a model over an open loopback connection. The connection is
the lease, so a crashed client releases its model. The server hosts models only; indexing and search
run in the calling process. `ModelServerEntry` enables it in the pix executable. Tests and benchmarks
start their own llama-server. See ADR-0026.

### MCP Server

`pix mcp` runs an Effect v4 MCP server over stdio. `MCP_PROTOCOLS` in `src/mcp/server.ts`
lists the supported versions: stateless `2026-07-28`, where each request carries its own metadata, and
`2024-11-05` to `2025-11-25` with an initialization handshake. The MCP host owns the process lifecycle: open stdin keeps
the process alive and EOF interrupts the server scope. The server builds indexing, SQLite, and
embedding layers once per process and serializes overlapping query tool calls with a semaphore.
SQLite remains usable from separate CLI processes; its WAL-backed connection does not hold a
permanent exclusive file lock. Its tools are `query`, `project_list`, `status`, `index`, `alias_list`, `alias_add`,
`alias_remove`, `alias_run`, and `project_list`; calls with a progress token get the current activity every
two seconds (`src/mcp/progress.ts`); reset, cache clearing, initialization, and config healing remain
CLI-only.

### Query Alias

Named set of query options, with or without a fixed search text, stored in `.pix/aliases.json` as a flat map keyed by alias name. Each value stores the optional search text as `queryText` (exposed as `query` by CLI and MCP) plus query options (`roots`, `top`, `ignorePath`, `onlyPath`, `contextLines`, `maxCharacters`, `groupByFile`, `noContent`, and `profile`). Output modes such as JSON and Clipboard Copy are runtime choices, not part of the alias. `pix run <name> [query]` executes it with optional request-scoped overrides; an alias without search text needs one there.

### Clipboard Copy

Runtime output mode that copies all returned query results to the system clipboard without changing search semantics.

### RankedChunk

Scorer output — ranks all chunks against a query. Shape: `{ chunkIndex: number, score: number }[]` sorted by score descending. Each scorer returns its own ranked list; RRF fuses N lists by rank position.

### RRF (Reciprocal Rank Fusion)

Fuses N ranked lists by rank position: `Σ weight * 1 / (k + rank_in_path)`. Raw scores are discarded — only rank position matters. k=60 (standard, configurable later). Pure function in `src/lib/retrieval/rrf.ts`.

### Fusion Strategy and Optimization Profiles

Production currently uses DBSF as the compatibility fusion for the five live channels. The schema-20
`search-priority` full benchmark selected DBSF over Relative Score for the current rollout: fit-all R@5
was `80.7%` versus `68.7%`, and fit-all Context@4k was `81.3%` versus `73.3%`; broader matrix validation
remains benchmark follow-up. RRF remains available as an explicit historical diagnostic and rollback
comparison. The
production seam is an explicit fusion method plus an evidence router, so Identity, CamelCase, BM25,
Dense, and the learned Sparse channel participate without fusion-specific channel branches. The router
may adjust each channel's base weight using score separation, score geometry, term coverage, pairwise
agreement, dense confidence, identifier likelihood, query length, and channel availability.
The promoted full configuration, including its `dbsf` fusion method, is
`PROMOTED_SEARCH_PRIORITY_CONFIG` in `src/domain/retrieval.ts`; `PRODUCTION_COMPATIBILITY_CONFIG` is a
direct alias. Named runtime profiles are registered in `PRODUCTION_PROFILES`; profiles without
matrix-derived values temporarily reuse the compatibility configuration and are marked experimental.

The benchmark's default `search-priority` profile weights the four authored query forms as
intent-weighted: `identifier=1`, `agentTask=2`, `naturalQuestion=3`, and `searchPhrase=4`, while still
reporting unweighted per-form results and holdout guardrails. This is an evaluation objective, not an
implicit runtime query label. Benchmark-only profiles such as `balanced`, `code-navigation`, and
`basic-exploration` may choose different query-form priorities, channel priors, and target metrics
(Recall@5/10/20/50 and context recall). See ADR-0019, issue #162 for production Sparse, and issue #163
for evidence-based fusion and optimization profiles.

Production queries accept the named profile selection `compatibility`, `balanced`, `code-navigation`, or
`natural-language`. Only `compatibility` currently has matrix-derived values; the remaining names are
runtime placeholders until their configurations are selected from the benchmark matrix.

Benchmark-owned corpus checkout and preparation live under `benchmarks/retrieval/corpus/`; quality
evaluation, profile seeds, and optimizer search live under `benchmarks/retrieval/evaluation/`; native
SQLite and worker execution live under `benchmarks/retrieval/execution/`. Current profile values are
marked `authored-seed` and are not presented as benchmark-derived weights. Production keeps only the
active router configuration and reusable fusion/evidence seams. A benchmark result is promoted explicitly
rather than making the production package responsible for discovering its own profile.

### Retrieval Quality Benchmark

Opt-in local suite under `benchmarks/` that imports pix chunking, identifier extraction, scorers,
query routing, RRF, and embedders directly. It is not a product CLI command and does not run in CI.
Pinned FastAPI, Effect v4, and fd corpora contain exact file-qualified gold symbols. The suite reports
Recall@5/10/20/50, Success@10/20, MRR, and context recall at fixed estimated-token budgets for individual
channels, all 15 channel subsets, weight grids, and all registered embedding models. Every intent has
identifier, search-phrase, natural-question, and agent-task representations which remain grouped in
five-fold validation after a deterministic per-repository shuffle and category/difficulty-stratified assignment. Leave-one-repository-out tests cross-codebase generalization; exact holdout
Shapley values explain marginal channel contribution. Embedders use automatic device selection and a
maximum batch size of two. Schema 7 also compares Weighted RRF, per-channel min-max relative-score
fusion, and three-sigma distribution-based score fusion with independently tuned positive weights,
then evaluates one evidence-based router across all query forms.
Schema-7 benchmark profiles trade runtime for coverage without changing retrieval semantics: `smoke`
uses fd and MiniLM, `develop` uses all corpora with MiniLM and grouped 3-fold, `validate` adds grouped
5-fold and repository holdouts, and `full` restores every fusion diagnostic for one selected model.
Schema 8 keeps the schema-5 linear router and its existing signals but applies its dynamic weights
through DBSF. Static and dynamic holdout columns therefore use the same score-fusion formula; the
artifact records that formula explicitly.
Schema 9 adds a composite score-geometry confidence signal to that linear router. It uses normalized
top-score gaps, score-curve area, plateau width, entropy, and effective candidate count. The `full`
profile evaluates the resulting router with RRF, relative-score, and DBSF while smaller profiles stay
on DBSF.
Schema 10 adds query-term coverage signals: BM25 IDF-weighted coverage, exact full-identifier
coverage, and CamelCase component coverage. These are mapped to their corresponding lexical channels;
dense receives a neutral value. Schema-10 artifacts include the two active fusion methods and fit-all
preview metrics in addition to grouped and repository holdouts.
Schema 11 replaces aggregate cross-channel agreement with symmetric pairwise agreement for all six
channel pairs at K=5, 10, and 20, evaluated with the active Relative Score and DBSF fusions.
Schema 12 adds dense confidence from the dense score distribution using top-score/median separation,
MAD-based robust deviation, and score-tail strength. Model- and repository-specific calibration is
not yet part of the router. The full milestone runs MiniLM and BGE separately with all three fusion
methods; model quality and cost are compared from the same pinned corpora and hold-out splits.
Schema 13 adds aggregate Recall@5 to quality summaries and reports and makes grouped intent-fold
assignment independent of manifest question order through a fixed-seed category/difficulty-stratified shuffle.
Short-profile fusion runs use Relative Score and DBSF; the full profile also runs RRF for milestone
comparisons.
Schema 14 records the router search strategy and compute-time breakdown in each artifact, including
corpus preparation, embedding, retrieval, static fusion search, and evidence-router search duration.
For runtime planning, `timings.evidenceRouterSearchDurationMs` is the relevant embedding-free wall-clock
measurement. The current `develop` calibration uses one DBSF fusion, grouped 3-fold, no repository
holdouts, one fit-all job, and three objective selections from each shared dynamic search. Its empirical
estimate is `T ~= 32.15 + 0.14 * chunks` seconds for 60 query samples; the complete job-count and
sample-scaling model is documented in ADR-0019.
Schema 15 adds deterministic one-stage proxy promotion to the evidence-router search. The benchmark evaluates the
current production router as an explicit holdout baseline, adds Recall@50, and uses one
shared Pareto search to select objective-specific candidates for direct retrieval, reranker top-20
candidate pools, and reranker top-50 candidate pools. Each candidate must remain within a 1% development
guardrail of the current Production router; grouped and leave-one-repository-out holdouts determine whether the
objective-specific candidates generalize. The three objectives are reported separately because direct
R@5 quality and reranker candidate-pool R@50 quality are different deployment goals.
Schema 17 (historical) adds a benchmark-only OpenSearch Distill sparse channel. It uses the verified ONNX document
export with max-pooled positive token logits and a matching static IDF query lookup; variable-length
document vectors are cached separately under `benchmarks/.cache/sparse`. Sparse-inclusive rankings,
five-channel score fusion, ten pairwise agreement signals, and separate sparse timing rows are recorded
in schema-17 artifacts. ADR-0020 promotes the validated Sparse contract to the production five-channel
fusion path and persists its IDF and postings in `.pix/index.db`.
Schema 19 removes the benchmark-owned Sparse encoder, in-process postings implementation, and separate
embedding caches. Benchmark profile fitting and optimizer search remain benchmark-owned, while the
fusion adapters and evidence signals are shared with production. Benchmarks compose the production
SparseEmbedder and IndexStore around a migrated SQLite database; current schema-24 runs persist that
benchmark database and channel rankings under `benchmarks/.cache/retrieval/v1/` for warm reuse. Dense
and Sparse ranking therefore execute through the same adapters as product queries. Experimental profile
fitting remains benchmark-owned. Every artifact includes the authored file-qualified ground truth and
both the current Production router and a fixed five-channel `1/1/1/1/1` historical RRF baseline. Channel combinations
and leave-one-channel-out variants use equal weights so channel contribution is not confounded by routing.
New repositories are represented by JSON manifests in `benchmarks/corpus/`, selected with
`PIX_BENCH_REPOS`, and cached under `benchmarks/.cache/repos/`.
The router uses only runtime-observable query length and identifier shape, within-channel score
separation, channel availability, and cross-channel rank agreement. Raw scores from different
channels are never compared. A deterministic coarse-to-fine beam search starts with 64 Halton global
scout points, then refines positive dynamic base weights (minimum 0.1) and per-channel
score/agreement coefficients in 0.1 steps; signed per-channel query slopes allow the same
length or identifier signal to boost one channel and damp another. Each coordinate sweep retains the
current beam elites, so a later coordinate cannot regress the best development candidate. Its parameters are selected on
development folds and evaluated unchanged against static weights on excluded intent folds and
repositories; authored query-form labels remain informed reference strata and are not router inputs.
This router remains benchmark-only until holdouts justify a production change.
Schema 24 exposes the historical `successive-halving` router search beside the default `proxy-promotion`
mode through `PIX_BENCH_ROUTER_STRATEGY`. Successive Halving uses the original lexicographic quality
comparator and `halvingKeepFactor`; both modes share the proxy/full evaluator pools and native worker
queue. Artifacts record the selected algorithm so FastAPI and other corpus comparisons remain
reproducible.
Benchmark weight and router searches use a benchmark-only prepared evaluator: each sample and
fusion method materializes per-chunk normalized or RRF contributions once, then candidate weights reuse
that data. Public `fuseRankings` semantics and its existing ranking, normalization, and typed-array caches
remain unchanged. The evaluator still materializes and sorts the full candidate union for every
configuration; partial top-K or metric-specialized evaluation remains future work. The explicit parallel
benchmark path uses a fixed native `node:worker_threads` pool (default `max(1, availableParallelism() - 1)`),
sends the prepared snapshot once per worker, and batches candidate weight vectors. Beam, cache, archive, and
selection state stay on the main thread; async candidate evaluations let independent router jobs share one
queue without a second controller-worker layer. The search APIs are async so serial and worker execution
share the same selection algorithm; `PIX_BENCH_WORKERS=0` selects serial evaluation, `workerCount: 1`
selects the serial pool through `createCandidateEvaluationPool`, and the runner's
`PIX_BENCH_SEARCH_MODE=serial` selects that serial pool mode. `PIX_BENCH_WORKER_BATCH_SIZE` bounds worker
messages. Router search diagnostics retain candidate snapshot and pool initialization time separately from
candidate evaluation time; benchmark timings also record shared candidate-queue startup and shutdown.
Evidence-router grouped-fold, repository-holdout, and fit-all jobs run concurrently on the main thread while
candidate batches use work-stealing tasks in the shared native queue. The queue caches each prepared snapshot
once per worker and defaults to one candidate per task because the benchmark's candidate costs are uneven;
`PIX_BENCH_WORKER_BATCH_SIZE` overrides that default. Results retain planner order through `Promise.all`.
Serial mode keeps the same algorithm on the main thread for comparison. Native worker startup or task
failures are surfaced and all workers are terminated before the benchmark fails.
Repository checkouts live under ignored `benchmarks/.cache/repos/`; generated artifacts live under
ignored `benchmarks/results/`. Benchmark Dense and Sparse vectors and channel rankings live under the
ignored `benchmarks/.cache/retrieval/v1/` cache; production indexes remain separate. See
`benchmarks/README.md` and `benchmarks/BASELINE.md`.
Schema 25 makes promotion an excluded-evidence decision: grouped intent folds and repository holdouts
must all be present and pass aggregate, query-form, and repository guardrails. Fit-all candidates are
diagnostic and inherit that decision. The last grouped fold is the explicit untouched final test and
must pass independently. Artifacts retain exact blocker values, deterministic grouped bootstrap
intervals, and fold-level selection/local-perturbation stability diagnostics.
Schema 26 adds binary NDCG@5/10/20/50 without changing the corpus or Production retrieval. Unique chunks
matching at least one resolved exact file-plus-symbol target receive gain one; duplicates and chunks
matching multiple targets cannot add repeated gain, and zero ideal gain returns NDCG zero. The direct
objective selects NDCG@5 first and is compared with a `direct-recall-first` ablation under identical
folds, seeds, and guardrails. Recall@20, Recall@50, and ContextRecall@4096 remain hard direct-retrieval
coverage guardrails; reranker objectives remain recall-first with the full Recall@5/10/20/50 and
ContextRecall@4096 guardrail set. Empty authored ground truth is rejected by the manifest schema. The
Recall-first direct ablation selects from the same archive without changing the three-scenario beam
budget, and both proxy-promotion and successive-halving perform objective-specific archive selection.

### Scorer

A retrieval path producing `RankedChunk[]`. BM25 and identifier scorers are pure functions over pre-built data. Dense ranking runs in SQLite through sqlite-vector; learned Sparse ranking runs in SQLite through indexed IDF/posting joins. SQLite is the sole implementation for both persisted-vector channels.

### Scorer Weight

Multiplier applied to a scorer's RRF contribution, set by query routing. Dialogs a retrieval path's influence up or down based on query characteristics. Not a normalization factor — RRF rank positions are already comparable across paths.

### Effect

Runtime and CLI framework (`effect@4.0.0-rc.108`, `effect/unstable/cli`, `@effect/platform-node@4.0.0-rc.108`). Chosen as a learning project and foundation for typed errors + structured concurrency.

### TypeScript and Effect Toolchain

TypeScript 7 is the project compiler and native TypeScript-Go language server. Vite+ runs formatting,
Oxlint, TypeScript-Go type checking, Vitest, and packaging. `@effect/tsgo` wraps TypeScript-Go with
Effect diagnostics and editor features; the `tsconfig.json` plugin identifier remains
`@effect/language-service` because that is the embedded plugin name. Effect tests use
`@effect/vitest`, while Vite+ remains the test runner. pnpm 11 is pinned through `packageManager`;
workspace-level overrides and the explicit native-script `allowBuilds` policy live in
`pnpm-workspace.yaml`.

### fallow

Rust-native codebase intelligence tool for TS/JS. Finds dead code, duplication, complexity hotspots.
Used as quality gate: `fallow --format json` after type-checking and tests.

### Adapter Test

Tests a single adapter (`src/services/*.ts`) with its real implementation against MemoryFileSystem. Only mocks dependencies that literally cannot run in CI (e.g. ONNX embedder). Asserts on domain types, not mock side-effects.

### Use Case Test

Tests a single use case (`src/application/*.ts`) through `testLayer()` with real adapters underneath. Asserts the domain result (e.g. `IndexResult`), not CLI output or console side-effects.

### Display Service

`Context.Service("Display")` in `src/domain/ports.ts`. Abstracts all CLI output behind structured methods. Commands and services use `yield* Display` — never `Console.log` or `Effect.logInfo` directly. Implementations in `src/display/`: `clack-display.ts`, `json-display.ts`, `silent-display.ts`. Entry types in `entries.ts`.

Methods:

| Method                       | Effect                                                                      | Human               | JSON           |
| ---------------------------- | --------------------------------------------------------------------------- | ------------------- | -------------- |
| `intro(title)`               | Opens a frame header                                                        | `clack.intro`       | no-op          |
| `outro(msg)`                 | Closes a frame                                                              | `clack.outro`       | no-op          |
| `log(msg, sev)`              | Styled permanent line (severity: info/success/warn/error)                   | `clack.log.*`       | no-op          |
| `note(content, title?)`      | Boxed note block                                                            | `clack.note`        | no-op          |
| `text(msg)`                  | Plain unstyled output line                                                  | `clack.log.message` | no-op          |
| `spinner(msg, eff)`          | Wrap effect with spinner (live text updates via `d.updateInteractive`)      | runs spinner        | runs effect    |
| `progress(opts, eff)`        | Wrap effect with progress bar (also accepts `d.updateInteractive` payloads) | runs bar            | runs effect    |
| `updateInteractive(payload)` | Update text & optionally advance progress bar                               | see below           | no-op          |
| `json(data)`                 | Structured agent output                                                     | no-op               | `stdout.write` |

**`d.select(message, options, defaultValue?)`**: Interactive selection prompt. Returns the chosen value. In `ClackDisplay`, renders via `clack.select` with `initialValue`. In `JsonDisplay`, returns `defaultValue` silently if provided; throws `InteractiveError` if not (agent must edit config and retry). In `SilentDisplay`, records `DisplayEntry.select` and returns `selectValue` (test override), `defaultValue`, or throws `InteractiveError`. Used by `pix config heal` for conflict resolution.

**`d.updateInteractive(payload)` payloads** (discriminated union, exclusive keys via `never`):

| Shape                          | Effect on spinner    | Effect on progress bar                              |
| ------------------------------ | -------------------- | --------------------------------------------------- |
| `"text"`                       | `s.message("text")`  | `b.advance(0, "text")`                              |
| `{ message }`                  | same as string       | same as string                                      |
| `{ message, advanceBy: N }`    | ignores advanceBy    | `b.advance(N, msg)`; state += N                     |
| `{ message, setTo: N }`        | ignores setTo        | `b.advance(N - state, msg)`; state = N              |
| `{ message, setToPercent: P }` | ignores setToPercent | `b.advance(target - state, msg)`; state = P% of max |

The progress bar's `{ value, max }` state is tracked immutably inside a `Ref` since `@clack` only exposes `advance(step)` — we compute the delta and clamp to `[0, max]`. Spinners ignore numeric fields.

Three implementations:

- **ClackDisplay** (`--json` not set): renders via `@clack/prompts` with spinners, styled icons, frames. Uses `Layer.effect` with a `Ref<ActiveInteractive>` scoped to the layer lifecycle — double-open (nested spinner/progress) silently ignores the second call and runs the effect directly.
- **JsonDisplay** (`--json` set): no-ops all interactive methods; `json()` writes to `stdout`
- **SilentDisplay** (tests): records `DisplayEntry[]` to a `Ref` for test assertions. Spinner/progress entries are recorded on scope entry (before the wrapped effect runs) for reliable assertions regardless of outcome.

**`DisplayEntry`**: Defined via `Data.TaggedEnum<{ intro, outro, log, note, text, spinner, progress, updateInteractive, json }>`. Provides typed constructors (`DisplayEntry.log({ message, severity })`) instead of manual `{ _tag: "log" as const, ... }` objects.

### Silent Display (test)

`tests/test-utils/silentDisplay.ts` creates a `Ref<DisplayEntry[]>` backed `SilentDisplay` layer for Command tests. Replaced the old `MockConsole` approach. Tests assert on structured entries (`entries[0]._tag === "json"`) instead of parsing raw stdout lines.

### Command Test

Tests the full `Command.run` → all layers → CLI output path. Exercises the composition root. Asserts on `SilentDisplay` ref entries or `Exit` status from `Command.run`.

### Default Embedder (test)

Zero-vector Dense Embedder and empty-vector Sparse Embedder provided by `testLayer()`. Used in Use Case and Command tests where model inference is irrelevant to the assertion.

### Memory FileSystem Layer

Shared utility for Adapter tests. Builds a `MemoryFileSystem.layer` pre-populated with fixture contents — the sole `FileSystem` provider with no competing real-FS implementation. Exported from `tests/test-utils/memfs.ts`. Adapter tests use minimal layers (`Layer.provideMerge(AdapterLive, memoryFsLayer(fixtures))`); Use Case and Command tests use the full `testLayer()`.

### Decision Coverage

The quality gate for tests: every branch (`if`, `Effect.catchTag`, `Exit`, fallback path) in `src/services/` and `src/application/` must be exercised at least once. No numerical line-coverage target; 0% branches in any file is a failure. Named for the decision-tree coverage it demands.

### Test Layer (`testLayer()`)

Factory in `tests/test-utils/testLayer.ts` that builds the full application layer against `MemoryFileSystem` with mocked Scanner and Embedder by default. Accepts overrides via `{ contents, scannerLayer, embedderLayer, displayLayer }` for fixture-driven test scenarios. Command tests supply `displayLayer` (via `silentDisplay()`) for output assertions.

### Embedder Mocking Policy

The ONNX Embedder is the **only** adapter permitted to be real in its Adapter test (`embedder.test.ts`) — all other test categories (Use Case, Command, other Adapter tests) must mock it via `defaultEmbedderLayer` (zero-vectors). Rationale: model correctness is tested once in isolation; speed and determinism matter everywhere else.

### Agent-ready

Structured JSON output on stdout (not stderr). Enables piping between `pix` and AI agents.

### CI (Continuous Integration)

Automated quality pipeline on PR to `main`: format + lint + type-check + test + build.
Effect TS-Go errors and warnings plus the fallow audit run non-blocking for surfacing insights;
suggestion-level Effect diagnostics remain available locally and to agents. See
[ADR 0004](docs/adr/0004-ci-cd-pipeline.md).

### Conventional Commits

Commit message convention: `feat:` (minor bump), `fix:` (patch bump), `feat!:` / `BREAKING CHANGE:` (major bump). Used by release-please to determine semver and generate changelogs.

### release-please

Google tool that scans conventional commits on `main`, opens release PRs with version bumps and changelog updates. Merge the PR to trigger publish.

### CodeRabbit

Automated PR code review, free for open source.

### Hexagonal Architecture (Ports & Adapters)

pix follows hexagonal architecture with three DDD layers. See [ADR 0003](docs/adr/0003-hexagonal-architecture.md).

### Port

A `Context.Service` interface in `src/domain/ports.ts` declaring what the application needs — no implementation, no infrastructure I/O. Examples: `ConfigStore`, `Scanner`, `ContentExtractor`, `Chunker`, `Embedder`, `IndexStore`, `Display`.

### Adapter

A concrete implementation of a port, living in `src/services/`. Each adapter is an `Effect.Layer`. Example: `OnnxEmbedderLive` provides `Embedder`; `IndexStoreLive` provides `IndexStore`.

### Domain Layer (`src/domain/`)

Domain models and contracts — no infrastructure I/O. Entities (`Config`, `Chunk`), value objects (`Embedding` with `dtype: EmbeddingDtype`), typed errors (`ConfigError`), and `Context.Service` port declarations use lightweight Effect primitives where needed.

### Application Layer (`src/application/`)

Use cases as `Context.Service` classes. Orchestration only — declares port dependencies via `yield*`, never touches files or ONNX directly. Examples: `InitProject`, `IndexProject`, `QueryProject`, `GetStatus`.

### Infrastructure Layer (`src/services/`)

Concrete adapters implementing domain ports. Reads/writes files, runs ONNX models, shells out. Each provides an `Effect.Layer` for its port tag.

### Use Case

A single business operation in the application layer. Depends on ports via `Context.Service` values. Testable with mock adapters.

### Composition Root (`src/index.ts`)

Single entry point that wires all layers: infrastructure → chunker → application → CLI. All dependencies satisfied in one place.

### CLI Commands

- `pix init` — Create `.pix/config.json` and the self-ignoring `.pix/.gitignore`. Prompts for model selection unless `--model MODEL` selects a registered model explicitly.
- `pix index` — Incrementally refresh the index. Unchanged files reuse chunk metadata, vectors, BM25 terms, and identifier postings; changed chunks use the embedding cache before inference. Repeat `--ignore-path PATTERN` and `--skip-extension EXTENSION` for one-shot exclusions. `--only-path PATTERN` (`--include`) refreshes only matching files and keeps the others as indexed.
- `pix query "<text>" [--root PROJECT] [--top N] [--json] [--context-lines N] [--ignore-path P] [--only-path P] [--max-characters N] [--no-group] [--no-content] [--profile compatibility|balanced|code-navigation|natural-language]` — Ensure the index is fresh, then run hybrid search. Missing indexes, source changes, and model/dtype changes are repaired automatically. Results are grouped by file unless `--no-group` is set: `top` counts files, each with its best chunk and up to three further line ranges. Source text loads only after top-K selection; `compatibility` is the matrix-calibrated runtime configuration and the other named profiles currently reuse it.
- `pix mcp` — Run the host-managed MCP stdio server exposing the shared read-only query API.
- `pix project list|name` — List indexed projects, or name the current one for `--project` and `--root`. `pix project query` is internal, see Search Across Projects
- `pix status` — Show index statistics and diagnostics. Like `pix reset`, it leaves a directory without an index unchanged
- `pix reset` — Delete the active SQLite index snapshot, in the main checkout also the base for new worktrees. The shared embedding cache stays
- `pix cache clear` — Delete the embeddings shared by all projects.
- `pix config heal` — Validate and repair `.pix/config.json`. Structural heal (fill missing fields from defaults) + coupled validation (model registry check). Prompts for each conflict in human mode; `--json` mode auto-applies defaults for healed conflicts, fails with `ConfigHealError` for unhealed conflicts.
- `pix bench` — Benchmark repeated `--device`, `--batch-size`, and `--sparse-batch-size` candidates. `--profile` selects the optimization objective and boolean `--apply` persists that profile's recommendation.

All one-shot commands support the global `--json` setting before or after any subcommand for
agent-ready structured output on stdout. `JsonOutput` in `src/cli-output.ts` is an Effect
`GlobalFlag.setting`; its parsed value selects the `Display` adapter without raw argument inspection.
The global settings `-C`/`--cwd` in `src/cli-cwd.ts` and `-P`/`--project` change the process directory before any command
layer is built, so adapters keep resolving project files against `process.cwd()`.
A shared `PixCliConfig` retains Effect's help, version, wizard, and completion actions while omitting
the unused log-level setting. Public commands and flags carry descriptions, unit-bearing metavariables,
defaults, and examples for generated help and shell completions. Numeric CLI values reuse domain
Schemas, profile/device choices come from domain vocabularies, and list-valued flags are repeatable.
The `pix run` command executes aliases. Effect RC.108 completion generation still omits global flags, command aliases, and repetition
cardinality; local flags avoid negative boolean names so it does not emit `--no-no-*` candidates.
A single JSON object is emitted at the end of successful operations (e.g.
`{ chunks, files, totalLines, byteSize, durationMs }`). Error output uses `reportError`, which calls
both `d.log(..., "error")` (human) and `d.json(error)` (agent).

## Relationships

- A **Scorer** consumes **ChunkEntry** data and produces a **RankedChunk** list
- **RRF** fuses N **RankedChunk** lists, each weighted by **Query Routing** output
- Production currently selects the promoted DBSF evidence-router configuration; RRF remains an explicit
  historical benchmark and rollback baseline
- **BM25 Index** is built once by the index pipeline, consumed by the BM25 **Scorer** at query time
- Retrieval channels expose `RankedChunk[]` through the production fusion seam. BM25 and identifiers
  score in pure functions; Dense and Sparse rank natively through `IndexStore`.

## Architecture Decisions

### Display service with JSON mode switching

CLI output goes through a `Display` context tag (`src/domain/ports.ts`). `CliDisplayLive` is a dynamic
layer selected from the parsed global `JsonOutput` setting. Its production adapters are `ClackDisplay`
(`src/display/clack-display.ts`, interactive, uses `@clack/prompts` for spinners, styled status, frames)
and `JsonDisplay` (`src/display/json-display.ts`, machine-readable, no-ops interactive methods, writes
JSON to stdout). A third implementation (`SilentDisplay`, `src/display/silent-display.ts`) records calls
to a `Ref<DisplayEntry[]>` for test assertions. Entry types are defined in `src/display/entries.ts`.

**Output separation**: `ClackDisplay.json` is a no-op — structured output never appears in human mode. `JsonDisplay` no-ops all interactive methods. Each Display handles its own surface. Commands call all methods unconditionally; no `if (!json)` branching. Error output uses `reportError` which calls both `d.log(..., "error")` (human) and `d.json(error)` (agent) — ClackDisplay renders the log, JsonDisplay emits the JSON.

**Interactive constraints**: Only one interactive line (spinner or progress bar) at a time. `d.updateInteractive(msg)` calls `s.message(msg)` on the active spinner or computes delta + calls `b.advance(delta, msg)` on the active progress bar. `d.progress()` stops any active spinner before starting the progress bar.

For spinners, text updates are sufficient visual feedback. For progress bars, `d.updateInteractive()` supports three position controls via discriminated union:

- `advanceBy: N` — advance the bar by N steps relative to current position
- `setTo: N` — jump to absolute position N (clamped to `[0, max]`)
- `setToPercent: P` — jump to P% of max (clamped to `[0, 100]`)

Position state is tracked locally (`state: { value, max }`) since `@clack` only exposes `advance(step)`. All delta computations clamp to `[0, max]` — safe against backwards moves or overshoot.

**Display flowing into app/services**: Display is composed into the AppLayer via `Layer.mergeAll(AppLayer, cliLayer)` in `src/index.ts`. Services that need operational logging (e.g. `index-project.ts` for scan/chunk/embed progress) use `d.updateInteractive()` or `d.log()`. Embedder GPU fallback uses `d.log(..., "warn")` — no `d.json()` calls in services; all structured output flows through the command layer.

### SQLite index storage

Generated index state lives in `.pix/index.db` and evolves through Effect SQL migrations. Ordinary tables hold Float32 embedding BLOBs; sqlite-vector performs exact or optional TurboQuant cosine scans. See ADR-0018.

### Model cache

The model directory holds ONNX and GGUF weights, tokenizers, and the portable llama.cpp build once per
user: `~/.cache/pix/models`, `$XDG_CACHE_HOME/pix/models`, or `%LOCALAPPDATA%\pix\models`. `PIX_MODEL_DIR`
overrides it. `modelDirectory()` in `src/lib/model-directory.ts` resolves it. Models work offline after the
first download. The Windows location also keeps ONNX files out of OneDrive, where `onnxruntime-node` cannot
load reparse points.

### Raw source code for embedding

No AST preprocessing, no comment stripping for MVP. Code semantics depend on syntax and structure.
Future: AST-based preprocessing as optional enhancement.

### Extension opt-out via skipExtensions

Users add extensions to `skipExtensions` in `config.json` to opt out of indexing (e.g. `.pdf`, `.mp4`). The domain processor map provides the base mapping; config entries swap processors to skip. `.gitignore` provides additional filtering. Future research: `.pixignore` for project-specific exclusions.

### Lazy source text and context

SQLite stores no source text or context. Query ranks persisted metadata first, then reads exact source offsets and requested context only for selected top-K results. The chunk content hash verifies that displayed source produced the ranked embedding. See ADR-0017.

### Multi-core search readiness

Search is structured for worker threads — `Effect.forEach` with concurrency parameter
used for batch processing. Single-threaded for MVP; multi-core via `worker_threads`
or `@effect/op` in Phase 3+.

### Hexagonal Architecture (DDD layers)

Domain (`src/domain/`), Application (`src/application/`), Infrastructure (`src/services/`)
with ports-as-tags and adapters-as-layers. See [ADR 0003](docs/adr/0003-hexagonal-architecture.md).

## Future Considerations

### ContentExtractor

Domain-level lookup table mapping file extensions to processing functions (`ContentExtractor`). Each processor is an `Effect<string, ProcessorError, FileSystem>` that extracts text from a file. Default processors: identity (code/text files read as-is), skip (binary/unsupported formats fail with `UnsupportedFormat`), transform (future: PDF extraction, Whisper transcription, etc.). Config allows users to add extensions to `skipExtensions` to opt out. Unknown extensions are skipped and reported at end of scan. Lives in `src/lib/config/processors.ts`.

### Secret Patterns

`secretPatterns` in the config lists regular expressions for credentials. `IndexProject` checks the text of
each new or changed file and stores a match as a `skipped-secret` diagnostic with its line, never with the
matched text. The file stays in the manifest without chunks, so the freshness check still works. The defaults
contain only formats that identify a credential on their own.

### File Size Limit

`maxFileBytes` in the config (1 MiB) leaves large files out before they are read and names each one as a
`skipped-file` diagnostic. In the Alacritty repository, four generated JSON files caused 37,403 of the
55,764 chunks.

### ProcessorError

Domain error type for content extraction failures. Tagged variants: `UnsupportedFormat` (binary/unknown file type), `ExtractionFailed` (transform pipeline error). Distinct from `ChunkerError` — extraction happens before chunking.

### Chunker

`chunkText(text, file, options)` resolves the file extension through the shared extension registry.
TypeScript, JavaScript, TSX, JSX, Python, and Rust use tree-sitter top-level AST units and greedily
pack adjacent units under the composite Dense/Sparse tokenizer count. Oversized units recurse through
AST children, ignoring atomic leaf nodes as split points and retaining outer syntax around nested
structural children, then lines, then safe lexical boundaries. Parserless extensions and malformed ASTs
use the token-aware line fallback; only an unsplittable leaf is skipped. Parser and skip events are
reported as persisted `IndexDiagnostic` entries instead of aborting the complete refresh.

### Scanner

Returns all files found during FS walk, applying root and nested `.gitignore` rules (unless
`ignoreGitignore` is true), `.git/info/exclude`, and `ignoredPaths` patterns. Each nested `.gitignore`
is evaluated relative to its directory and inherited only by that subtree. No extension filtering —
that concern moved to `ContentExtractor`. `scanFiles(ignoredPaths, ignoreGitignore?)` applies ignore
patterns during directory walk.

### Config

Replaced `files: Record<string, number>` (unused) with `skipExtensions: readonly string[]`. Users add extensions here to opt out of indexing. Domain processor map is always the base; config overrides swap entries to skip. Fields include optional `chunkTokens`, `embedder.batchSize` (default 16), the pinned `sparseEmbedder` model/query contracts with document batch size 2, `ignoreGitignore` (default false), and `vectorSearch` (`mode`: exact/auto/turboquant; `turboQuantThreshold`: default 50000). Updated `ignoredPaths` defaults: removed `.agents`, `.github`; added `.vite-hooks`, `.fallow`.

### Extension→Processor mapping (Phase 2+)

Lookup table that decides how each file extension is processed:

- **Known code extensions** (`.ts`, `.py`, `.rs`, etc.) → ContentExtractor (identity) → Chunker → Embedder (MVP behavior)
- **Known binary extensions** (`.pdf`, `.mp4`, `.jpg`, `.zip`, `.exe`, etc.) → Skip with info log; unknown/unrecognized extensions trigger a warning. Future Phase 2+ converts to text first (e.g. PDF→text extraction, MP4→Whisper transcription)
- **Future: AST preprocessing** — language-specific improvements beyond the shared top-level units
- **Future: Extension→Processor mapping** — lookup table that decides how each file extension is processed
- Multi-model support (OpenAI, Mistral, OpenRouter)
- Top-K retrieval to limit result set size
- In-memory search optimization (mmap for large indexes)
- `.pixignore` as additional blacklist (research needed)
- Ranking improvements for query results
- Structured query history in `.pix/history.jsonl` for future alias recommendations. Each entry could record timestamp, query text, options, duration, and result metadata so a future LLM workflow can suggest useful **Query Alias** candidates.
