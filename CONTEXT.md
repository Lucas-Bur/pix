# pix — Context

## Glossary

### BM25

Lexical retrieval algorithm scoring chunks by term frequency × inverse document frequency. Corpus statistics (term frequencies, document frequencies, chunk lengths) are pre-built at index time and stored in `.pix/index.db`. Constants: k1=1.5, b=0.75 (standard Okapi BM25).

### BM25 Index

Pre-computed BM25 statistics stored as schema-validated JSON inside `.pix/index.db`: average chunk length, per-term document frequencies, per-chunk term frequencies, per-chunk lengths. Built during `pix index` and deleted on `pix reset`.

### Parser

Tree-sitter grammar that the user installs with `pix parser` for all projects. `src/domain/parsers.ts` pins the npm
packages, the port `ParserStore` installs and removes them, and `loadParser` in `src/lib/parsing/load-parser.ts` loads
their native modules. The extension registry names the grammar of each file type. A file without its parser is split
along lines, and its diagnostic names the `parser`. The next refresh after an installation processes these files again.
Tests copy all parsers from the dev dependencies (`tests/test-utils/install-parsers.ts`). See ADR-0035.
The parser `pdf` is not a grammar but LiteParse, and PDFs without it are not indexed.

### PDF

The port `PdfParser` returns the pages of a PDF as Markdown. `readPdf` in `src/services/pdf-parser.ts` runs the native module in a
process of its own with limits for time and memory. `joinPages` puts a line with a form feed between the pages, and the
chunker sets the `page` of each chunk. Lines and offsets of these chunks refer to the extracted text, which the table
`document_texts` in `.pix/index.db` keeps, so queries need neither the PDF nor the parser. The manifest has the hash of the PDF bytes.
An `UnreadableFile` error, for example for a scan, leaves the file in the manifest without chunks, so it is not read again until
it changes. See ADR-0036.

### Chunk

A piece of source code produced by the chunker. The chunks of a file cover all of its text except
whitespace between them. In AST-supported files the syntax tree suggests where to cut, and small
neighbours are greedily packed by composite token count. Markdown is cut at its `#` headings. Other files
without a parser use a token-aware line fallback. Stored as one metadata row in `.pix/index.db`; source text remains in the
source file, or for a PDF in the index, and is loaded only for selected query results. The effective per-chunk limit is the
optional configured `chunkTokens` cap constrained by the active Dense and Sparse `maxInputTokens`.
`overlapLines` applies only to parserless fallback chunks. Chunk IDs use the exact source range.

### ChunkEntry

Raw data loaded from the index and passed to scorers at query time. Contains chunk identity, exact source range, content hash, Dense vector, learned Sparse vector, and file location; no source text or context.

### Config

Runtime configuration stored in `.pix/config.json`. `pix init` also writes `.pix/.gitignore` with `*`,
so all pix-owned state ignores itself without requiring a root `.gitignore` entry. Contains Dense and Sparse model contracts, devices,
input batch sizes, optional token-aware chunk parameters (`chunkTokens`, parserless
`overlapLines`, concurrency), ignored paths, and skip extensions.
Missing fields are filled on read: the server settings of a preset model from `LLAMA_EMBEDDING_PRESETS`, everything else from `DEFAULT_CONFIG`. An unknown name, a wrong type, or another model without its server settings fails with `ConfigValidationError`. Reading never writes the file.

### Embedder

Component that turns text into vectors. It is an HTTP client of a llama-server that pix owns or the user runs. Default model: F2LLM v2 80M (320 dims, batch size 4). See ADR-0031.

The server provides pooled vectors and token counts. `embedder.llamaServer` supplies the GGUF
artifact identity, dimensions, and token limit.

`pix config` writes project settings for the Dense model and the optional rank-pooling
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
root, name, repository, and whether it is a linked worktree. `ProjectRegistry.find` resolves a name for
`--project` and `--root`: a single main checkout wins over its worktrees, but inside a linked worktree a project of
the same repository means the one in that worktree. See ADR-0029.

### Search Across Projects

`pix query --root` and the MCP `roots` parameter search several projects together. `ProjectRegistry.resolve` finds
each project by directory or name, and all Git repositories in a directory for `DIRECTORY/*`; a directory excluded by the Git rules around it is a project of its own.
`ProjectSearch` runs `pix project query` once per root in its own process. `mergeProjects` fuses the raw channel
scores of all results again, because fused scores only compare chunks of one project. `StartDirectory` is the
directory that relative arguments refer to. See ADR-0030.

### Base Index and Overlay

A linked Git worktree stores only chunks that differ from a base index. The base is an unchanging copy of the
main checkout's index in `<git common dir>/pix/base-<project>.db`. In a bare repository, the first indexed
worktree provides it. Every worktree holds its own hard link `.pix/base.db`, so a newer base never changes an
existing overlay. `base_ref` and `base_chunks` in `.pix/index.db` name the base and its visible chunks. The
IndexStore adapter merges both, no use case knows about it. `makeOverlay` in
`src/services/sqlite-index-store/overlay.ts` returns merged reads and alone keeps which base the index uses.
`findLinkedWorktree` in `src/services/worktree.ts` reads Git's files without the git executable. Not used with
`vectorSearch.mode: turboquant`. See ADR-0028.

### Sparse Embedder

The learned lexical-semantic encoder is required. Documents run through OpenSearch v2 Mini on llama.cpp. Pix downloads
its safetensors checkpoint, folds the prediction head into one more BERT layer (`src/lib/sparse/masked-lm-gguf.ts`), and
serves the GGUF from an unmodified llama-server. The adapter weighs only the tokens that occur in the
chunk with `log1p(relu(value))`. Queries run only the tokenizer, with `@huggingface/tokenizers` inside pix. SQLite
applies the persisted static IDF table. `tokenizer.json` and `idf.json` are pinned by SHA-256 in the model directory.
llama-server cannot tokenize for this model, because its GGUF carries a placeholder vocabulary. `SPARSE_CONTRACT`
in `src/domain/sparse.ts` names everything that the stored vectors depend on. See ADR-0020, ADR-0024, and ADR-0031.

### Channel Device

Device that computed the embeddings of one channel, plus the preferred devices that failed before it and why. `Embedder.getDevice` and `SparseEmbedder.getDevice` report it once the model is loaded. `pix index` stores both in `index_meta.devices`, so `pix status` can show them without loading a model. A refresh that reuses every vector keeps the stored value. Managed llama.cpp servers report the backend from their startup log; external servers report `external`.

### Hardware Benchmark

`pix bench` measures the throughput of Dense and learned Sparse embedding per batch size, with chunks of the project
after a warmup. Dense defaults to the batch sizes `1,4,8,16`; Sparse to `1,2,4,8`. The one with the
most chunks per second is the recommendation. `--apply` writes both to `.pix/config.json`.

### InteractiveError

`Data.TaggedError` raised when `Display.select` is called without a `defaultValue` in a non-interactive context (`--json` mode). Signals that the agent needs to edit the config file directly and retry.

### ModelMismatchError

`Data.TaggedError` raised at query time when `config.embedder.model` differs from the model recorded in `.pix/index.db`. Prevents silent wrong results when config is changed without re-indexing. Contains `configModel` and `indexModel` for actionable error messages. Re-indexing resolves the mismatch.

### Scanner

Discovers files to index. Walks the project tree via `FileSystem.FileSystem`, applies root and nested
`.gitignore` rules relative to their directories via the `ignore` package, and returns all files.
Deeper rules can override matching parent rules while ignored parent directories remain untraversed.
Extension-based filtering is handled downstream by the ContentExtractor processor map. Configurable
`ignoredPaths` patterns are merged with the root `.gitignore` and `.git/info/exclude`. The defaults include
`.pix`, `node_modules`, `.git`, `dist`, and `build`. A list in the config replaces them.
Files without a dot in their name are read for two bytes: `#!` marks them as scripts (`isScript`), which are indexed
as plain text. For directories that only Git rules ignore, the scanner checks the directory and its direct children
for a `.git` directory and returns them as `excludedRepositories`. Linked worktrees do not count.

### IndexStore

Owns `.pix/index.db`, which contains active chunks and Float32 Dense embedding BLOBs, one Dense vector per file, learned Sparse metadata/IDF/postings, file observations, BM25, identifier postings, the resolved chunk-token contract, and Effect SQL migration history. All vectors are computed before one short SQLite transaction replaces the index, so inference never holds the write lock. Dense and Sparse inference run at the same time. Editable config and aliases remain files. A changed chunk-token limit or `INDEX_CONTENT_VERSION` sends all source files through chunking again; vectors of unchanged chunks are reused. Raise the version whenever chunks, words, identifiers, imports, or the text of the file vectors are derived differently. File paths are stored and printed relative to the project root, so a copied `.pix` stays reusable in another checkout.

### Core Scope

init, incremental index, self-refreshing query, status, reset, and explicit embedding-cache clearing. No cloud providers or GUI.

### Query Routing

The router sets the weight of each ranking before fusion. It starts from `BASE_WEIGHTS` (ADR-0032, ADR-0033) and
multiplies each weight by a factor in `productionWeights`. The factor depends on the signals of the query
(see **Signal**), such as the share of its words that the index knows. The fitted values are in
`SIGNAL_COEFFICIENTS` (ADR-0038) and apply to every Dense model. `mergeProjects` fuses the results of several projects
again with the mean of their adjusted weights. The influences in `PRODUCTION_ROUTER_CONFIG` are zero and only used by the
router search of the benchmark.

### Channel

Ranking of chunks for a query, listed in `CHANNEL_NAMES`: `identity`, `camelcase`, `bm25`, `dense`, and `sparse`. Each
channel finds up to 200 candidates (`candidateDepth`) and gives them a score. Fusion normalizes the scores of each
channel and adds them up, each times the weight of its channel. The normalized scores of `bm25` and `sparse` can exceed 1
(`OPEN_CHANNELS`). Only channels add candidates. **Coverage** and a **File Signal** only change the scores of candidates.

### Coverage

Ranking of chunks by how much of the query they contain (`rankCoverage` in `src/lib/retrieval/coverage.ts`): the share of
its words, weighted by IDF, that are in the text or path of the chunk, squared. Other forms of a word count, words such as
"where" do not. It reads the vocabulary of the BM25 index, so nothing of it is stored. It is no **Channel**, because it
adds no candidates. See ADR-0038.

### Signal

Number from 0 to 1 that describes a query, never a single result. It gives no points to a chunk or file. It only changes
how much each ranking counts for this query. `QUERY_SIGNAL_NAMES` lists both: `bm25Coverage` is the share of the query's
words that the index knows, weighted by IDF, and `identifierLikelihood` is 1 for a query without spaces.
`productionWeights` multiplies a base weight by `exp(constant + sum(coefficient * signal))`, so a coefficient of 0 means that the signal has no effect.

To place new information, ask whether it differs between the results of one query. If it does, it belongs in a channel
when it scores chunks, in a file signal when it scores files, and in the path weights when it is a fixed factor for a
path pattern. If it is the same for all results and should change how much the rankings count, it is a signal. A new
signal needs a new fit of `SIGNAL_COEFFICIENTS` (ADR-0038).

### File Signal

Ranking of whole files, listed in `FILE_SIGNAL_NAMES`. Despite its name, it is not a **Signal**: it gives points to
files. Its weight starts from `BASE_WEIGHTS`, and the query signals adjust it like that of a **Channel**.
`fuseWithFiles` adds its normalized value, times the adjusted weight, to every chunk of the file that a channel found.
`importNames` is BM25 over the names under which other files import a file. `extractModule` reads the imports of a file,
and `buildImportNameIndex` matches them to files again at every refresh. `fileStart` is the cosine similarity to one
Dense vector per file, for its path and first 1,500 characters (`src/lib/file-start.ts`, `IndexStore.searchFiles`).
Results carry the raw scores in `channels`, because `mergeProjects` needs them. See ADR-0033.

### Path Weights

`pathWeights` in the config lists gitignore-style patterns with a factor above 0 and at most 1. `applyPathWeights`
(`src/lib/retrieval/path-weights.ts`) multiplies the fused scores and sorts again, after path filters and before the
reranker shortlist, file grouping, and top-K. The last matching entry decides. Each result of a project carries its
`pathWeight`, because `mergeProjects` fuses again and has to apply the weight to the new fused score. The reranker
score is not weighted. `testFiles` (`pix config --lower-tests`, `--test-path`) lowers `TEST_PATHS` and the patterns of
the project, and `activePathWeights` puts this entry in front of the others. This is on by default, but `pathWeightsFor`
leaves it out for a query that mentions tests. Nothing in the index depends on the weights.

### Query API

Transport-independent retrieval boundary shared by CLI, saved aliases, and MCP. `QueryRequestSchema`
defines the search text (`query`, the same name as the CLI argument) plus retrieval options; `runQuery()` applies shared defaults, refreshes the index,
runs hybrid retrieval, and applies the character budget. While it checks the index, it already starts
the pix-owned Dense and reranker servers side by side. CLI-only presentation controls such as
`--json` and `--copy` stay outside this API. The CLI renders `QueryResponse`; the MCP adapter returns
the same structured response through a read-only `query` tool. `rank` is the only field that defines
the result order. `score` is explained in Score. `rerankScore` is present only on
results a reranker scored; it then decides the order, and its scale depends on the reranker model.
`within` names the smallest declaration that has all lines of the result and more, including the
comments and decorators in front of it. See ADR-0017.

### Score

The `score` of a result is the cosine similarity of its own Dense vector to the query, printed as `similarity` by the CLI. It
depends on nothing else, so filters, path weights, grouping, other projects, and the reranker never change it. A
cosine that is not positive counts as 0, because `IndexStore.searchDense` leaves these chunks out. TurboQuant values are
approximate. `QueryProject` reads it from the complete Dense ranking, because `channels.dense` is missing beyond the
candidate depth. Only `rank` has the order. The fused scores that decide it stay inside `QueryProject` and
`mergeProjects`, and only compare the candidates of one query. See ADR-0039.

### Similar Places

`pix similar` (`FindSimilar` in `src/application/find-similar.ts`) returns two lists that are never mixed. `copies`
compares structures: `codeStructure` (`src/lib/similarity/code-structure.ts`) turns a file into hashes of six
consecutive tokens, where all names, all strings, and all numbers are the same. `createCopyFinder` slides a window with the length of the
place over each file. Rare runs count more. All code files are read for each search, nothing of this is in the index.
`related` ranks the chunks by the stored Dense vectors against the average vector of the place, embedded as a
document. See ADR-0037.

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
the process alive and EOF interrupts the server scope. The first query builds the indexing, SQLite, and
embedding layers. If that fails, for example because of an invalid config, the query returns the reason and the next one
tries again. After that the layers stay for the whole process. The server serializes overlapping query tool calls with a semaphore.
SQLite remains usable from separate CLI processes; its WAL-backed connection does not hold a
permanent exclusive file lock. Its tools are `query` and `project_list`. The definition of every tool costs tokens in every agent
session, so everything besides searching stays in the CLI, and the server instructions point to `pix --help`.
They also list the saved aliases as of the server start. `query` takes an `alias`, returns locations unless
`includeText` is set, and rejects unknown parameters with the list of accepted ones. Source text is limited to
20,000 characters per response unless an alias sets `maxCharacters`. A `TextTruncated` warning reports the cut. Calls with a progress token get the current activity every
two seconds (`src/mcp/progress.ts`).
`launchForClient` in `src/mcp/client-connection.ts` also ends the process when the client left output unread. A failed write
to stdout counts as a closed stdin. After the end of stdin, a client that takes nothing for `STALL_MS` is gone, which takes
up to twice that time. Then, and after a signal, the rest of the output is dropped, so that the scope of the server can
close and release SQLite and the models. On Windows, Node blocks while it writes to a full pipe, so there a client that
only closes stdin and keeps the reading end open can still hold the process.

### Setup Check

`pix doctor` (`src/application/check-setup.ts`) returns one `SetupCheck` per part of the setup, with a stable `id`, a
`state`, and the `next` step. The port `SetupInspector` looks at the machine and never changes anything. It uses the
functions that a real run uses, such as `locateLlamaServer`, `managedModelFiles`, and `isParserUsable`, so both agree.
It loads native modules in a process of their own first, because a damaged one crashes the process. `DoctorLayer`
contains no adapter that opens the index or loads a native module, so it builds on a damaged installation. A check that
crashes becomes a warning and never hides the others.

### Query Alias

Named set of query options, with or without a fixed search text, stored in `.pix/aliases.json` as a flat map keyed by alias name. Each value stores the optional search text `query` plus query options (`roots`, `top`, `ignorePath`, `onlyPath`, `contextLines`, `maxCharacters`, `groupByFile`, and `noContent`). Output modes such as JSON and Clipboard Copy are runtime choices, not part of the alias. `pix query [query] --alias <name>` and the MCP parameter `alias` use it. The options of the alias `default` (`DEFAULT_ALIAS`) apply to every query of the project. `planQuery` fills a request in this order: request, alias, default alias, built-in defaults. Saved roots are relative to the project, those of other repositories absolute, because a linked worktree without own aliases uses those of its main checkout. Roots of a request are relative to `StartDirectory`. The process that `ProjectSearch` starts for each root ignores aliases.

### Clipboard Copy

Runtime output mode that copies all returned query results to the system clipboard without changing search semantics.

### RankedChunk

Scorer output — ranks all chunks against a query. Shape: `{ chunkIndex: number, score: number }[]` sorted by score descending. Each scorer returns its own ranked list, and fusion combines them.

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
adjusts the base weight of each channel with the signals of the query.
The production configuration, including its `dbsf` fusion method, is `PRODUCTION_ROUTER_CONFIG` in
`src/domain/retrieval.ts`. `SIGNAL_COEFFICIENTS` in the same file adjusts its base weights to each query.

The benchmark's default `search-priority` profile weights the four authored query forms as
intent-weighted: `identifier=1`, `agentTask=2`, `naturalQuestion=3`, and `searchPhrase=4`, while still
reporting unweighted per-form results and holdout guardrails. This is an evaluation objective, not an
implicit runtime query label. Benchmark-only profiles such as `balanced`, `code-navigation`, and
`basic-exploration` may choose different query-form priorities, channel priors, and target metrics
(Recall@5/10/20/50 and context recall). See ADR-0019, issue #162 for production Sparse, and issue #163
for evidence-based fusion and optimization profiles.

Benchmark-owned corpus checkout and preparation live under `benchmarks/retrieval/corpus/`; quality
evaluation, profile seeds, and optimizer search live under `benchmarks/retrieval/evaluation/`; native
SQLite and worker execution live under `benchmarks/retrieval/execution/`. Current profile values are
marked `authored-seed` and are not presented as benchmark-derived weights. Production keeps only the
active router configuration and reusable fusion/evidence seams. A benchmark result is promoted explicitly
rather than making the production package responsible for discovering its own profile.

### Retrieval Quality Benchmark

Local suite under `benchmarks/` that measures pix chunking, all five rankings, and their fusion on pinned
public repositories. It is not a product command and does not run in CI. `benchmarks/README.md` describes
commands and metrics, `benchmarks/BASELINE.md` lists results, and `benchmarks/HISTORY.md` explains earlier
artifact schemas.

### Scorer

Implementation that produces the `RankedChunk[]` of one **Channel**. BM25 and identifier scorers are pure functions over pre-built data. Dense ranking runs in SQLite through sqlite-vector; learned Sparse ranking runs in SQLite through indexed IDF/posting joins. SQLite is the sole implementation for both persisted-vector channels.

### Scorer Weight

Multiplier for the normalized scores of a **Channel** or **File Signal** during fusion. Query Routing sets it for each query from the base weight and the signals.

### Effect

Runtime and CLI framework (`effect`, `effect/cli`, `@effect/platform-node`, all version 4). Chosen as a learning project and foundation for typed errors + structured concurrency.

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

Tests a single adapter (`src/services/*.ts`) with its real implementation against MemoryFileSystem. Only mocks dependencies that literally cannot run in CI (e.g. a llama-server). Asserts on domain types, not mock side-effects.

### Use Case Test

Tests a single use case (`src/application/*.ts`) through `testLayer()` with real adapters underneath. Asserts the domain result (e.g. `IndexResult`), not CLI output or console side-effects.

### Display Service

`Context.Service("Display")` in `src/domain/ports.ts`. Abstracts all CLI output behind structured methods. Commands and services use `yield* Display` — never `Console.log` or `Effect.logInfo` directly. Implementations in `src/display/`: `clack-display.ts`, `json-display.ts`, `silent-display.ts`. Entry types in `entries.ts`.

Methods:

| Method                       | Effect                                                                      | Human               | JSON           |
| ---------------------------- | --------------------------------------------------------------------------- | ------------------- | -------------- |
| `intro(title)`               | Opens a frame header                                                        | `clack.intro`       | no-op          |
| `outro(msg)`                 | Closes a frame                                                              | `clack.outro`       | no-op          |
| `log(msg, sev, logged?)`     | Styled permanent line (severity: info/success/warn/error)                   | `clack.log.*`       | no-op          |
| `note(content, title?)`      | Boxed note block                                                            | `clack.note`        | no-op          |
| `text(msg, logged?)`         | Plain unstyled output line. The event log contains only `logged`            | `clack.log.message` | no-op          |
| `spinner(msg, eff)`          | Wrap effect with spinner (live text updates via `d.updateInteractive`)      | runs spinner        | runs effect    |
| `progress(opts, eff)`        | Wrap effect with progress bar (also accepts `d.updateInteractive` payloads) | runs bar            | runs effect    |
| `updateInteractive(payload)` | Update text & optionally advance progress bar                               | see below           | no-op          |
| `json(data)`                 | Structured agent output                                                     | no-op               | `stdout.write` |

**`d.select(message, options, defaultValue?)`**: Interactive selection prompt. Returns the chosen value. In `ClackDisplay`, renders via `clack.select` with `initialValue`. In `JsonDisplay`, returns `defaultValue` silently if provided; throws `InteractiveError` if not (agent must edit config and retry). In `SilentDisplay`, records `DisplayEntry.select` and returns `selectValue` (test override), `defaultValue`, or throws `InteractiveError`.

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

### Event Log

`.pix/logs/events.jsonl` has the messages of the CLI commands. `appendLogEntry` in `src/display/logging.ts` writes it, keeps
it below about 1 MiB, and never fails a command. `d.text` logs only its second argument, because the text can have source
text. The query log (`src/services/query-log.ts`) is separate.

### Silent Display (test)

`tests/test-utils/silentDisplay.ts` creates a `Ref<DisplayEntry[]>` backed `SilentDisplay` layer for Command tests. Replaced the old `MockConsole` approach. Tests assert on structured entries (`entries[0]._tag === "json"`) instead of parsing raw stdout lines.

### Command Test

Tests the full `Command.run` → all layers → CLI output path. Exercises the composition root. Asserts on `SilentDisplay` ref entries or `Exit` status from `Command.run`.

### E2E Test

`tests/e2e/*.e2e.ts` runs the built `dist/index.mjs` as a child process on a temporary copy of a project from
`tests/fixtures/`, with real models, SQLite, and files. Asserts on files, line ranges, and refresh kinds, never on
scores, durations, or devices. `vp run test:e2e` runs it, `vp test` does not. `PIX_KEEP_ALIVE=0` keeps it off the
shared model server.

### Default Embedder (test)

Zero-vector Dense Embedder and empty-vector Sparse Embedder provided by `testLayer()`. Used in Use Case and Command tests where model inference is irrelevant to the assertion.

### Memory FileSystem Layer

Shared utility for Adapter tests. Builds a `MemoryFileSystem.layer` pre-populated with fixture contents — the sole `FileSystem` provider with no competing real-FS implementation. Exported from `tests/test-utils/memfs.ts`. Adapter tests use minimal layers (`Layer.provideMerge(AdapterLive, memoryFsLayer(fixtures))`); Use Case and Command tests use the full `testLayer()`.

### Decision Coverage

The quality gate for tests: every branch (`if`, `Effect.catchTag`, `Exit`, fallback path) in `src/services/` and `src/application/` must be exercised at least once. No numerical line-coverage target; 0% branches in any file is a failure. Named for the decision-tree coverage it demands.

### Test Layer (`testLayer()`)

Factory in `tests/test-utils/testLayer.ts` that builds the full application layer against `MemoryFileSystem` with mocked Scanner and Embedder by default. Accepts overrides via `{ contents, scannerLayer, embedderLayer, displayLayer }` for fixture-driven test scenarios. Command tests supply `displayLayer` (via `silentDisplay()`) for output assertions.

### Embedder Mocking Policy

Only E2E tests run a model. Use Case and Command tests use `defaultEmbedderLayer` (zero-vectors), Adapter tests replace the llama-server or its HTTP responses. The retrieval benchmarks run the real models.

### Agent-ready

Structured JSON output on stdout (not stderr). Enables piping between `pix` and AI agents.

### CI (Continuous Integration)

Automated quality pipeline on PR to `main`: format + lint + type-check + test + build.
A separate job runs the E2E tests on the CPU and caches the models.
Effect TS-Go errors and warnings plus the fallow audit run non-blocking for surfacing insights;
suggestion-level Effect diagnostics remain available locally and to agents. See
[ADR 0004](docs/adr/0004-ci-cd-pipeline.md).

### Conventional Commits

Commit message convention: `feat:` (minor bump), `fix:` (patch bump), `feat!:` / `BREAKING CHANGE:` (major bump). Used by release-please to determine semver and generate changelogs.

### release-please

Google tool that scans conventional commits on `main`, opens release PRs with version bumps and changelog updates. Merge the PR to trigger publish.

### Hexagonal Architecture (Ports & Adapters)

pix follows hexagonal architecture with three DDD layers. See [ADR 0003](docs/adr/0003-hexagonal-architecture.md).

### Port

A `Context.Service` interface in `src/domain/ports.ts` declaring what the application needs — no implementation, no infrastructure I/O. Examples: `ConfigStore`, `Scanner`, `ContentExtractor`, `Chunker`, `Embedder`, `IndexStore`, `Display`.

### Adapter

A concrete implementation of a port, living in `src/services/`. Each adapter is an `Effect.Layer`. Example: `SparseEmbedderLive` provides `SparseEmbedder`; `IndexStoreLive` provides `IndexStore`.

### Domain Layer (`src/domain/`)

Domain models and contracts — no infrastructure I/O. Entities (`Config`, `Chunk`), value objects (`Embedding`), typed errors (`ConfigError`), and `Context.Service` port declarations use lightweight Effect primitives where needed.

### Application Layer (`src/application/`)

Use cases as `Context.Service` classes. Orchestration only — declares port dependencies via `yield*`, never touches files or models directly. Examples: `InitProject`, `IndexProject`, `QueryProject`, `GetStatus`.

`IndexProject` decides the order of a run and what the user sees at its end. Two modules do most of the work.
`makePrepareFiles` (`prepare-files.ts`) turns files into chunks and identifiers and decides which files of the previous
index stay. `makePlanVectors` (`plan-vectors.ts`) finds known vectors in the previous index and the shared cache, and
computes the others.

### Infrastructure Layer (`src/services/`)

Concrete adapters implementing domain ports. Reads/writes files, starts llama-server, shells out. Each provides an `Effect.Layer` for its port tag.

### Use Case

A single business operation in the application layer. Depends on ports via `Context.Service` values. Testable with mock adapters.

### Composition Root (`src/index.ts`)

Single entry point that wires all layers: infrastructure → chunker → application → CLI. All dependencies satisfied in one place.

### CLI Commands

- `pix init` — Create `.pix/config.json` and the self-ignoring `.pix/.gitignore` with the default settings.
- `pix similar FILE[:LINE[-LINE]] [--top N] [--ignore-path P] [--only-path P]` — Refresh the index, then list copies of a place and places with a similar meaning
- `pix index` — Incrementally refresh the index. Unchanged files reuse chunk metadata, vectors, BM25 terms, and identifier postings; changed chunks use the embedding cache before inference. Repeat `--ignore-path PATTERN` and `--skip-extension EXTENSION` for one-shot exclusions. `--only-path PATTERN` (`--include`) refreshes only matching files and keeps the others as indexed.
- `pix query ["<text>"] [--alias NAME] [--root PROJECT] [--top N] [--json] [--context-lines N] [--ignore-path P] [--only-path P] [--max-characters N] [--no-group] [--no-content]` — Ensure the index is fresh, then run hybrid search. Missing indexes, source changes, and model changes are repaired automatically. Results are grouped by file unless `--no-group` is set: `top` counts files, each with its best chunk and up to three further line ranges. Source text loads only after top-K selection.
- `pix mcp` — Run the host-managed MCP stdio server exposing the shared read-only query API.
- `pix project list|name` — List indexed projects, or name the current one for `--project` and `--root`. `pix project query` is internal, see Search Across Projects
- `pix config [show]` — Change the model, the reranker, and the rank of test files, in a menu or with flags
- `pix alias add|list|remove` — Save query options under a name
- `pix server status|stop` — Show or stop the background model server
- `pix parser [list|add|remove]` — Choose the installed parsers in a menu, or by name for agents and scripts
- `pix status` — Show index statistics and diagnostics. Like `pix reset`, it leaves a directory without an index unchanged
- `pix doctor` — Check everything pix needs and name the next step. Exit code 1 for a problem that keeps pix from searching
- `pix reset` — Delete the active SQLite index snapshot, in the main checkout also the base for new worktrees. The shared embedding cache stays
- `pix cache clear` — Delete the embeddings shared by all projects.
- `pix bench` — Measure repeated `--batch-size` and `--sparse-batch-size` candidates. `--apply` saves the fastest ones.

All one-shot commands support the global `--json` setting before or after any subcommand for
agent-ready structured output on stdout. `JsonOutput` in `src/cli-output.ts` is an Effect
`GlobalFlag.setting`; its parsed value selects the `Display` adapter without raw argument inspection.
The global settings `-C`/`--cwd` in `src/cli-cwd.ts` and `-P`/`--project` change the process directory before any command
layer is built, so adapters keep resolving project files against `process.cwd()`.
A shared `PixCliConfig` retains Effect's help, version, wizard, and completion actions while omitting
the unused log-level setting. Public commands and flags carry descriptions, unit-bearing metavariables,
defaults, and examples for generated help and shell completions. Numeric CLI values reuse domain
Schemas, profile/device choices come from domain vocabularies, and list-valued flags are repeatable.
Effect RC.108 completion generation still omits global flags, command aliases, and repetition
cardinality; local flags avoid negative boolean names so it does not emit `--no-no-*` candidates.
A single JSON object is emitted at the end of successful operations (e.g.
`{ chunks, files, totalLines, byteSize, durationMs }`). Error output uses `reportError`, which calls
both `d.log(..., "error")` (human) and `d.json(error)` (agent).

## Relationships

- A **Scorer** consumes **ChunkEntry** data and produces a **RankedChunk** list
- Fusion combines the **RankedChunk** list of each **Channel**, weighted by **Query Routing** output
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

**Display flowing into app/services**: Display is composed into the AppLayer via `Layer.mergeAll(AppLayer, cliLayer)` in `src/index.ts`. Services that need operational logging (e.g. `index-project.ts` for scan/chunk/embed progress) use `d.updateInteractive()` or `d.log()`. No `d.json()` calls in services; all structured output flows through the command layer.

### SQLite index storage

Generated index state lives in `.pix/index.db` and evolves through Effect SQL migrations. Ordinary tables hold Float32 embedding BLOBs; sqlite-vector performs exact or optional TurboQuant cosine scans. See ADR-0018.

### Model cache

The model directory holds GGUF weights, the Sparse tokenizer, and the portable llama.cpp build once per
user: `~/.cache/pix/models`, `$XDG_CACHE_HOME/pix/models`, or `%LOCALAPPDATA%\pix\models`. `PIX_MODEL_DIR`
overrides it. `modelDirectory()` in `src/lib/model-directory.ts` resolves it. Models work offline after the
first download.

### Raw source code for embedding

No AST preprocessing, no comment stripping for MVP. Code semantics depend on syntax and structure.
Future: AST-based preprocessing as optional enhancement.

### Extension opt-out via skipExtensions

Users add extensions to `skipExtensions` in `config.json` to opt out of indexing (e.g. `.pdf`, `.mp4`). The domain processor map provides the base mapping; config entries swap processors to skip. `.gitignore` provides additional filtering. Future research: `.pixignore` for project-specific exclusions.

### Lazy source text and context

SQLite stores no source text or context, except for the text of PDFs. Query ranks persisted metadata first, then reads exact source offsets and requested context only for selected top-K results. The chunk content hash verifies that displayed source produced the ranked embedding. See ADR-0017.

### Multi-core search readiness

Search is structured for worker threads — `Effect.forEach` with concurrency parameter
used for batch processing. Single-threaded for MVP; multi-core via `worker_threads`
or `@effect/op` in Phase 3+.

### Hexagonal Architecture (DDD layers)

Domain (`src/domain/`), Application (`src/application/`), Infrastructure (`src/services/`)
with ports-as-tags and adapters-as-layers. See [ADR 0003](docs/adr/0003-hexagonal-architecture.md).

## Future Considerations

### ContentExtractor

Domain-level lookup table mapping file extensions to processing functions (`ContentExtractor`). Each processor is an `Effect<string, ProcessorError, FileSystem>` that extracts text from a file. Default processors: identity (code/text files read as-is), skip (opted-out formats fail with `UnsupportedFormat`), transform (`pdfProcessor`). Config allows users to add extensions to `skipExtensions` to opt out. Unknown extensions are skipped and reported at end of scan. Lives in `src/lib/config/processors.ts`.

### Secret Patterns

`secretPatterns` in the config lists regular expressions for credentials. `prepare-files.ts` checks the text of
each new or changed file and stores a match as a `skipped-secret` diagnostic with its line, never with the
matched text. The file stays in the manifest without chunks, so the freshness check still works. The defaults
contain only formats that identify a credential on their own.

### File Size Limit

`maxFileBytes` in the config (1 MiB) leaves large files out before they are read and names each one as a
`skipped-file` diagnostic. In the Alacritty repository, four generated JSON files caused 37,403 of the
55,764 chunks. PDFs have a limit of 100 MiB, because their size depends on images.

### ProcessorError

Domain error type for content extraction failures. Tagged variants: `UnsupportedFormat` (binary/unknown file type), `ExtractionFailed` (reading failed, another attempt may work), `UnreadableFile` (no accessible text until the file changes or its parser is installed). Distinct from `ChunkerError` — extraction happens before chunking.

### Chunker

`chunkText(text, file, options)` resolves the file extension through the shared extension registry.
For TypeScript, JavaScript, TSX, JSX, Python, Rust, Java, Kotlin, Go, C, and C++, the tree-sitter syntax tree
suggests cut positions, also when it contains syntax errors. The chunks partition the file: a range
over the composite Dense/Sparse token limit is cut between AST children that have a structure of their
own, then between lines, then at safe lexical boundaries, and small neighbours are greedily packed
again. A signature that fits into a chunk stays with the first statements of its body, and a named
declaration that has to be split starts a new chunk. In a Vue or Svelte component, `readComponent`
(`src/lib/parsing/component.ts`) replaces everything outside its scripts with spaces for the TypeScript parser, so all
offsets stay those of the file, and a component that does not fit into one chunk is cut at its scripts, template, and
style first. Markdown is cut at `#` headings outside of fenced
code (`src/lib/parsing/markdown.ts`), and long sections between lines. Other parserless extensions and files in which the
parser finds no structure use the token-aware line fallback; only an unsplittable leaf is skipped.
Parser and skip events are reported as persisted `IndexDiagnostic` entries instead of aborting the
complete refresh.

### Scanner

Returns all files found during FS walk, applying root and nested `.gitignore` rules (unless
`ignoreGitignore` is true), `.git/info/exclude`, and `ignoredPaths` patterns. Each nested `.gitignore`
is evaluated relative to its directory and inherited only by that subtree. No extension filtering —
that concern moved to `ContentExtractor`. `scanFiles(ignoredPaths, ignoreGitignore?)` applies ignore
patterns during directory walk.

### Config

Replaced `files: Record<string, number>` (unused) with `skipExtensions: readonly string[]`. Users add extensions here to opt out of indexing. Domain processor map is always the base; config overrides swap entries to skip. Fields include optional `chunkTokens`, `embedder.batchSize` (default 4), the pinned `sparseEmbedder` model/query contracts with document batch size 8, `ignoreGitignore` (default false), and `vectorSearch` (`mode`: exact/auto/turboquant; `turboQuantThreshold`: default 50000). Updated `ignoredPaths` defaults: removed `.agents`, `.github`; added `.vite-hooks`, `.fallow`.

### Extension→Processor mapping (Phase 2+)

Lookup table that decides how each file extension is processed:

- **Known code extensions** (`.ts`, `.py`, `.rs`, etc.) → ContentExtractor (identity) → Chunker → Embedder (MVP behavior)
- **Known binary extensions** (`.mp4`, `.jpg`, `.zip`, `.exe`, etc.) → Skip with info log; unknown/unrecognized extensions trigger a warning. Future Phase 2+ converts to text first (e.g. MP4→Whisper transcription)
- **Future: AST preprocessing** — language-specific improvements beyond the shared top-level units
- **Future: Extension→Processor mapping** — lookup table that decides how each file extension is processed
- Multi-model support (OpenAI, Mistral, OpenRouter)
- Top-K retrieval to limit result set size
- In-memory search optimization (mmap for large indexes)
- `.pixignore` as additional blacklist (research needed)
- Ranking improvements for query results
- Alias recommendations from the query log of the CLI and the MCP server (`src/application/log-query.ts`).
