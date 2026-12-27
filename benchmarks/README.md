# Retrieval Quality Benchmark

This local-only suite measures whether pix retrieves the right source locations. It is separate from
`pix bench`, which measures embedding hardware throughput, and it does not add a product CLI or MCP
surface.

## Questions

The suite answers five questions independently:

1. Do identity, CamelCase, BM25, dense, and sparse retrieval each contribute useful candidates?
2. Does the production DBSF configuration improve `Recall@K` and binary `NDCG@K` over individual channels and combinations?
3. Does full RRF reduce the quality gap between a small general embedder and a code-specific one?
4. How much authored ground truth fits into fixed context budgets?
5. Can one evidence-based router outperform static weights without knowing the authored query form?

[llama.cpp measurements](./llama-cpp-embedding-research.md) cover embedding speed and model compatibility. The retrieval matrix evaluates first-stage ranking. The separate
[staged quality benchmark](./code-retrieval-staged-quality.md) measures recall at the reranker
cutoff and LateOn quality on frozen candidate lists. It provides evidence for issue #101.

## Local-First Retrieval Strategy

pix targets ordinary developer laptops, so retrieval quality must be considered together with index
cost, memory use, query latency, and context size. The benchmark therefore starts with several cheap,
complementary candidate generators and learns when their evidence is trustworthy instead of relying
on one large retriever followed by an expensive reranker.

This ordering matters because retrieval and reranking solve different problems. Identity, CamelCase,
BM25, a small dense model, and the experimental sparse channel can contribute candidates that another channel misses. Evidence-aware
fusion improves the candidate pool itself; a reranker can only reorder candidates already present.
Sending 100 weak candidates through a reranker also spends compute on work that better routing may
avoid. The intended pipeline is therefore:

1. Generate complementary candidates with small local channels, including sparse token-weight postings.
2. Use query and channel evidence to suppress noise and fuse a compact high-recall set.
3. Pack the strongest complete chunks into the available context budget.
4. Add a reranker only if holdout results show that gold locations consistently enter a small
   candidate pool but remain outside the required top ranks.

The goal is not to reject rerankers categorically. It is to make candidate generation strong enough
that no reranker is needed for common queries, or that an optional reranker only processes a small
pool such as 20 candidates to select the final 10. This maximizes retrieval quality per unit of local
compute and lets small embedding models remain useful on hardware without a high-end accelerator. If
lexical, identity, and agreement evidence close most of the quality gap between a small dense model
and a larger one after fusion, that is a successful result: the system should pay for a stronger model
only when its incremental holdout quality justifies the additional indexing time, memory, and latency.

## Corpora

Every corpus is pinned and contains 15 manually verified navigation intents. Each intent has four
query representations: exact identifier, search phrase, natural question, and agent task. All four
representations remain in the same validation fold. Gold targets are exact `file + symbol` pairs.
Matching uses extracted identifiers or exact declaration syntax inside the specified file; loose
symbol-name segment matching is not accepted.

The existing corpus needs no NDCG-specific labels. Every resolved chunk matching one or more exact
gold targets has binary gain `1`; non-matching chunks have gain `0`. A chunk that resolves multiple
targets and a duplicate occurrence of the same chunk each contribute at most once. NDCG is `0` when
no gold target resolves. Manifest decoding rejects empty ground-truth arrays, and corpus preparation
rejects authored targets that do not resolve to a chunk.

| Corpus    | Revision                                   | Language   | Size band | Indexed scope                                      |
| --------- | ------------------------------------------ | ---------- | --------- | -------------------------------------------------- |
| FastAPI   | `95f8322ee1dcda7ceace7b1c4f6c9915b36d748f` | Python     | medium    | `fastapi/**/*.py`                                  |
| beets     | `b7952299941543d4507ac7931edb223acd684b3d` | Python     | medium    | importer, library, autotag, database, and UI code  |
| Effect v4 | `9263ba30c4535b655cf69a14f44a43cb9a93921e` | TypeScript | large     | `packages/effect/src/**/*.ts`                      |
| fd        | `41532d114e2ba565fb5367d606c111b29b96450c` | Rust       | small     | `src/**/*.rs`                                      |
| Alacritty | `94e7c8874e526b1e67b349d9ba30ddf81669119e` | Rust       | medium    | application and terminal source files              |
| T3 Code   | `badae6a5cc8325dcd5a145bea6f7b8ac692818a1` | TypeScript | medium    | server, web state/browser, and shared source files |

Effect's vendored Scalar and Swagger browser bundles are excluded explicitly. They are minified
JavaScript stored in giant TypeScript string literals, exceed Tree-sitter's input limit, and are not
meaningful source-navigation targets.

### Question types

The manifests in `benchmarks/corpus/question-types` hold 59 further questions from issues #206 and #205. They
cover cases the questions above miss:

| Type                   | Questions | Corpora                             | What it measures                                                           |
| ---------------------- | --------: | ----------------------------------- | -------------------------------------------------------------------------- |
| `german-question-code` |         6 | fd, Wahllokalsystem                 | German question, answer in code. Wahllokalsystem has competing German docs |
| `german-question-docs` |         5 | Wahllokalsystem                     | German question, answer in German documentation                            |
| `near-duplicate-class` |         6 | T3 Code, Wahllokalsystem            | Several classes or adapters with similar names and almost the same code    |
| `document-version`     |         5 | OpenAPI                             | Five versions of one specification, one of them has the answer             |
| `production-code`      |        15 | T3 Code, Wahllokalsystem, beets     | Answer in production code, with tests for the same behavior next to it     |
| `test-code`            |        17 | fd, T3 Code, Wahllokalsystem, beets | Answer in a test file. Issue #205 must not make these unreachable          |
| `outdated-document`    |         5 | Cloud Platform                      | Architecture decisions, where older ones contradict the current one        |

| Corpus          | Revision                                   | License           | Indexed scope                                                                  |
| --------------- | ------------------------------------------ | ----------------- | ------------------------------------------------------------------------------ |
| beets           | `b7952299941543d4507ac7931edb223acd684b3d` | MIT               | importer, library, autotag and database code with their tests and test helpers |
| Cloud Platform  | `4dadd1881d98bc4b66d097b45eb9115da78f1c8b` | MIT               | architecture decision records without `cp30/`                                  |
| fd              | `41532d114e2ba565fb5367d606c111b29b96450c` | MIT or Apache-2.0 | `src/**/*.rs` and `tests/**/*.rs`                                              |
| OpenAPI         | `4f86429f134f7e48b6351563549b4502fc69de52` | Apache-2.0        | specification 2.0, 3.0.3, 3.0.4, 3.1.0 and 3.2.0                               |
| T3 Code         | `badae6a5cc8325dcd5a145bea6f7b8ac692818a1` | MIT               | `apps/server/src/provider/Layers/**/*.ts` including tests                      |
| Wahllokalsystem | `18e7ed673fcc3216dd6f53bdfff05ebe4fafef13` | MIT               | German documentation, three Java services and the shared Java modules          |

Each question has one query, written as a full sentence. The other three query forms exist for router
fitting, and an exact identifier would remove the difficulty these types are about. The gold target is
`file + symbol` as above, or `file + text` for documents and for tests that are named by a string. The
text is part of one line and must occur exactly once in the indexed corpus, which
`bench:retrieval:corpus` checks. A symbol names the method with the answer instead of its class,
because a long class is split and the chunk with its declaration does not contain the answer.

These questions never reach the router. `loadCorpusManifests` reads only the 90 questions in
`benchmarks/corpus`, so folds, fitting, objectives, guardrails and promotion work on the same
questions as before.

### Needed files

`benchmarks/corpus/needed-files` has 230 questions about 17 repositories. An answer has one or more `parts`. All parts are
needed, and each part can name several places of which one is enough. The file metrics count a part as found when any of
its files is listed. `type` says what the question tests: one place (`single`), several that each answer it (`any`), two or
three files that are needed together (`multi`), or no program code (`other`).

The questions have three written forms: a question, keywords, and a likely name. Keywords and name are guesses of an agent
that saw neither the code nor the answers, so a wrong name is part of the test. For Click, Gin, Gson, Hono, and jq, the
questions were written before looking at the code as well. The shipped coefficients were not fitted to these five. The
loader builds the fourth form, `agentTask`, from all three in one text, the way the MCP server asks agents to write a
query.

| Repository                                                                                           | Language              | License             |
| ---------------------------------------------------------------------------------------------------- | --------------------- | ------------------- |
| [Apollo](https://github.com/apolloconfig/apollo)                                                     | Java                  | Apache-2.0          |
| [Click](https://github.com/pallets/click)                                                            | Python                | BSD-3-Clause        |
| [Django Oscar](https://github.com/django-oscar/django-oscar)                                         | Python                | BSD-3-Clause        |
| [eShop](https://github.com/dotnet/eShop)                                                             | C#                    | MIT                 |
| [Exposed](https://github.com/JetBrains/Exposed)                                                      | Kotlin                | Apache-2.0          |
| [Full Stack FastAPI Template](https://github.com/fastapi/full-stack-fastapi-template)                | Python and TypeScript | MIT                 |
| [Gin](https://github.com/gin-gonic/gin)                                                              | Go                    | MIT                 |
| [Gson](https://github.com/google/gson)                                                               | Java                  | Apache-2.0          |
| [Hono](https://github.com/honojs/hono)                                                               | TypeScript            | MIT                 |
| [jq](https://github.com/jqlang/jq)                                                                   | C                     | MIT, docs CC BY 3.0 |
| [Langfuse](https://github.com/langfuse/langfuse), without its `ee` directories                       | TypeScript            | MIT                 |
| [LevelDB](https://github.com/google/leveldb)                                                         | C++                   | BSD-3-Clause        |
| [libuv](https://github.com/libuv/libuv)                                                              | C                     | MIT, docs CC BY 4.0 |
| [Now in Android](https://github.com/android/nowinandroid)                                            | Kotlin                | Apache-2.0          |
| [Spring Petclinic Microservices](https://github.com/spring-petclinic/spring-petclinic-microservices) | Java                  | Apache-2.0          |
| [tRPC](https://github.com/trpc/trpc)                                                                 | TypeScript            | MIT                 |
| [Umami](https://github.com/umami-software/umami)                                                     | TypeScript            | MIT                 |

The manifests quote at most one line per answer, name the file, and pin the revision.

#### Grep baseline

The variant `grep` answers "would a text search have found it?" with the same chunks and metrics. It
is implemented in `benchmarks/retrieval/evaluation/grep.ts` and calls no external tool:

1. The question is split into lower case words. Words with fewer than three characters and a fixed
   list of English and German function words are dropped.
2. A line matches when it contains any of the words as a substring, like `grep -i -F -e word1 -e word2`.
3. Grep does not rank. The baseline puts chunks with more distinct words first, then chunks with more
   matching lines, then the order of the files.

The ranking makes the baseline stronger than plain grep output. It is weaker than an agent that
translates the question, guesses identifiers or searches again after reading the first hits.

## Commands

Run the deterministic authored fixture:

```bash
vp run bench:retrieval:fixture
```

Validate all pinned checkouts and gold locations without loading embedding models:

```bash
vp run bench:retrieval:corpus
```

Measure the question types with pix and grep. This needs an embedding model but runs no router search:

```bash
vp run bench:retrieval:question-types
```

The first run took about four minutes on a laptop GPU, later runs almost two minutes because the index
is cached. It writes `benchmarks/results/question-types-*.json` and a Markdown report with the quality
by type and the rank of the answer for each question. `PIX_BENCH_MODELS` selects the model.

Fit the coefficients of the router to all questions of the three directories:

```bash
vp run bench:retrieval:router-fit
```

Collecting the rankings needs an embedding model and takes most of the time. The fit itself takes about a minute. The
report in `benchmarks/results/router-fit-*.md` has the gain on each repository when it was left out of the fit, the gain
of the shipped coefficients, and the new values. The command changes no source file: compare the values, then copy them to
`SIGNAL_COEFFICIENTS`. A decision needs repositories that no fit has seen. The five new ones were already used
for the decision in ADR-0038.
`PIX_BENCH_REPOS` selects repositories and `PIX_BENCH_MODELS` the model.

Use the smallest profile that provides the evidence needed for the current change:

```bash
vp run bench:retrieval:smoke
vp run bench:retrieval:develop
vp run bench:retrieval:validate
vp run bench:retrieval:full
```

| Profile    | Repositories | Models   | Validation                    | Static fusion | Router fusion | Diagnostics            |
| ---------- | ------------ | -------- | ----------------------------- | ------------- | ------------- | ---------------------- |
| `smoke`    | fd           | F2LLM    | grouped 5-fold                | DBSF          | DBSF          | current router         |
| `develop`  | all six      | F2LLM    | grouped 3-fold                | DBSF          | DBSF          | current router         |
| `validate` | all six      | F2LLM    | grouped 5-fold and repository | DBSF          | DBSF          | current router         |
| `full`     | all six      | selected | grouped 5-fold and repository | all three     | all three     | all active diagnostics |

Run every profile, model, and optimization-profile invocation from the matrix manifest, then merge
the artifacts:

```bash
vp run bench:retrieval:matrix
```

This command runs 30 model-backed benchmarks. Use it for release evidence, not the development loop.

### Corpus-size influence

`vp run bench:retrieval:corpus-size` plans deterministic sub-samples of a pinned corpus at 200, 500,
1000, 2500, 5000, and full chunk counts. Every sub-sample keeps the gold chunks of its evaluated
questions resolvable; questions whose gold no longer fits the size budget are dropped and recorded.

The sweep module (`benchmarks/retrieval/evaluation/corpus-size.ts`) runs the same search protocol per
size, records the optimum series with exact `(corpus size, fusion, profile, objective, strategy,
fold)` coordinates, and fits a per-channel log-linear model over `log(chunkCount)`. A sensitivity
check compares weight shifts between adjacent sizes against the combined one-standard-error noise
band and recommends promoting a corpus-size factor only when a shift leaves that band.

The model-backed sweep (`vp run bench:retrieval:corpus-size:model`) runs the real per-size search on
one corpus; select it with `PIX_BENCH_CORPUS_SIZE_REPO` and `PIX_BENCH_CORPUS_SIZES`. The first real
measurements and the resulting decision live in ADR 0022: the learned-sparse channel deserves less
weight as corpora grow, all other channels flip signs between corpora, and the production factor is
deferred until the promotion bar is met. The real multiplicative-vs-log-linear comparison runs with
`vp run bench:retrieval:router-models` and feeds ADR 0021.

### Knob decisions

Every search knob has a recorded status so work stops re-litigating settled ones:

| Knob                                        | Status                                                                                          | Evidence              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- |
| Router model (multiplicative vs log-linear) | Settled: keep multiplicative; switch at the next mandatory promoted-config re-fit               | ADR 0021              |
| Router search strategy                      | Settled and deleted: only `halving-funnel` remains (beam control removed)                       | BASELINE (#189)       |
| Finalist budget                             | Settled: 256 (384 measured identical, +65 s)                                                    | BASELINE (#189)       |
| Local Sobol cloud (points/radius)           | Settled: 16 points, radius 2 (32/r3 added no quality)                                           | BASELINE (#189)       |
| Scout sequence (sobol/halton/random)        | Settled: all inside noise; sobol default                                                        | BASELINE (schema 29)  |
| Wide-vs-deep passes                         | Settled: 1 wide pass matches 2 narrow passes at 45% fewer evals                                 | BASELINE (schema 29)  |
| Corpus-size factor                          | Deferred with promotion bar; sweep stays as standing measurement                                | ADR 0022              |
| Fitting methods, selection rules            | Diagnostics only, recorded per comparison run                                                   | ADR 0021              |
| Chunking (chunkTokens)                      | Settled: 512 for all four Dense presets, measured with an equal text budget                     | BASELINE (2026-12-23) |
| Path or names in front of chunks            | Settled: no gain, Dense gets worse                                                              | BASELINE (2026-12-23) |
| Channel weights of F2LLM and Qwen3          | Settled: a refit after the chunker and identifier fixes gained nothing on held-out repositories | BASELINE (2026-12-23) |

`bench:retrieval` aliases `bench:retrieval:validate`. Every profile measures the same physical
rankings and retrieval variants; profiles only control matrix size, holdout coverage, and expensive
diagnostics. The selected profile is recorded in schema-33 artifacts without changing retrieval
semantics. The full profile includes all three fusion methods; short profiles intentionally omit RRF
to keep development runs fast.

The first run clones repositories into `benchmarks/.cache/repos` and downloads missing Hugging Face
models. Dense and Sparse use the production embedders and their automatic device selection.
The maximum embedding batch size is two; unusually long chunks run individually. Dense and Sparse
vectors are kept in one SQLite database per corpus below `benchmarks/.cache/retrieval/v3`. Its name
depends on the chunks and the model settings, so a changed chunker computes new vectors. Rankings are
computed in every run, so a changed scorer always takes effect.
Limit an exploratory run with comma-separated environment variables:

```powershell
$env:PIX_BENCH_REPOS = "fd"
$env:PIX_BENCH_MODELS = "f2llm-v2-80m"
$env:PIX_BENCH_OPTIMIZATION_PROFILE = "search-priority"
$env:PIX_BENCH_SCOUT_SEQUENCE = "sobol"
vp run bench:retrieval:validate
```

### Corpus Manifests

Corpus definitions live in `benchmarks/corpus/*.json`. The loader discovers every JSON manifest in
that directory, so adding another repository normally requires only a new manifest. Each manifest
pins the repository URL and revision, declares `includeRoots`, `excludePaths`, and `extensions`, and
contains exact `file + symbol` ground truth for its authored questions. The checkout is cloned into
`benchmarks/.cache/repos/<manifest.id>` and is never committed.

Use `PIX_BENCH_REPOS` to select manifests for an exploratory run; omit it to use every manifest (the
`smoke` profile still defaults to `fd`). `PIX_BENCH_MODELS` selects exactly one embedding model for
all profiles. Examples:

```powershell
$env:PIX_BENCH_REPOS = "fd,fastapi"
$env:PIX_BENCH_MODELS = "f2llm-v2-80m"
vp run bench:retrieval:develop
```

For a new repository, add and validate its manifest with `vp run bench:retrieval:corpus` before any
embedding run. Keep the revision pinned and add manually verified gold symbols; the external checkout
is reproducible from the manifest and does not belong in the Git repository.

The full profile still uses one model per process. To compare F2LLM and Bekko, run the full profile once
per model and compare their artifacts:

```powershell
$env:PIX_BENCH_MODELS = "f2llm-v2-80m"
vp run bench:retrieval:full
$env:PIX_BENCH_MODELS = "bekko-a25m"
vp run bench:retrieval:full
```

The built-in repository IDs are `alacritty`, `beets`, `effect-v4`, `fastapi`, `fd`, and `t3code`;
additional IDs come from added manifests. Every profile runs exactly one model,
defaulting to F2LLM. Select another with `PIX_BENCH_MODELS`. Supported values are the presets in
`src/domain/llama-models.ts`:

- `f2llm-v2-80m`
- `bekko-a25m`
- `qwen3-embedding-0.6b`
- `jina-v2-code`

### Matrix manifest

`benchmarks/matrix/full.json` defines the complete benchmark matrix as explicit run axes. It expands
to 17,280 coordinates across all models, repositories, fusion methods, optimization profiles, router
objectives, grouped folds, and repository holdouts.

`expandBenchmarkMatrixManifest` expands the manifest in a stable order. Pass the resulting plan and
schema-33 artifacts to `mergeBenchmarkMatrix`. The merge rejects duplicate, missing, and unexpected
coordinates. Each merged coordinate retains the complete router result, search diagnostics, source
timestamp, and source timing record. `artifactSerializationDurationMs` records the preflight JSON
serialization time for each source artifact.

The router search is the `halving-funnel`: it proxy-scores 512 broad scouts, keeps 32 survivors,
proxy-scores 16 radius-2 Sobol points per survivor, and fully evaluates 256 finalists plus the static
base seeds once. The funnel and the static weight searches share the same candidate evaluator and
native worker queue. The final archive selection is
objective-specific, so Direct and Reranker rows are real comparisons rather than repeated labels.

The global scouts default to the deterministic Sobol sequence. Set `PIX_BENCH_SCOUT_SEQUENCE` to
`halton` or `random` to seed the funnel differently; comparisons must keep the scout count,
seeds, folds, and objectives identical.

## Matrix

Each dense model embeds a repository and all query representations once. The production SparseEmbedder
encodes the same chunks and tokenizes queries. The production IndexStore persists all vectors and the
static IDF in an in-memory SQLite database; SQLite performs Dense and Sparse ranking. The five physical
channel rankings are reused for every fusion experiment:

- each physical channel: identity, CamelCase, BM25, dense, sparse
- the existing ablations plus sparse-only, sparse pairings, and sparse-inclusive RRF
- a fixed five-channel `1/1/1/1/1` RRF baseline, equal-weight combinations and ablations
- the historical RRF routing (`rrf`)
- `production`, the fusion of a product query, with the weights from `productionWeights` and the default
  `pathWeights`. It includes the signals for whole files, with imports from the complete repository. The "current Production router" of the guardrails below uses the same weights without these signals
- `grep`, the text search baseline described above
- a coarse relative weight grid with 1,023 raw configurations followed by bounded 0.1-step refinement
- exact Shapley contribution for holdout `Recall@20`
- static Weighted RRF, relative-score, and distribution-based score fusion with independently tuned
  weights
- an evidence router using query length and identifier shape plus each channel's availability,
  scale-independent score separation, and cross-channel top-rank agreement

This separates channel contribution from model sensitivity without repeating embedding inference for
every ablation.

### Fusion Methods

Weighted RRF uses rank positions and deliberately discards raw score magnitude. Relative-score fusion
min-max normalizes each channel's top-200 scores before a weighted sum. DBSF computes each top-200
list's mean and sample standard deviation, maps the three-sigma interval to a comparable scale, then
sums weighted normalized scores. A constant or single-result channel contributes 0.5 instead of
dividing by zero. Missing candidates contribute nothing. Every fusion method selects its own positive
weights; weights are not transferred between formulas with different semantics.
Schema 8 used DBSF for both sides of the evidence-router comparison. Schema 9 added a composite
score-geometry confidence signal to the same linear router. Short-profile fusion searches use Relative
Score and DBSF; the full profile also includes RRF for milestone comparisons.

## Validation

Weight selection uses two grouped strategies:

- Grouped 5-fold: each repository's intent groups are deterministically shuffled with a fixed seed,
  then assigned to the least-loaded fold for that category, difficulty, and overall sample count. The
  four query representations of an intent never cross folds, and repository identity is mixed into every
  fold rather than held out. Rare classes cannot appear in every fold, so they are distributed as evenly
  as their count permits.
- Leave-one-repository-out: calibrate on two repositories and validate on the third. This is emitted
  only when multiple repositories are selected in the same run.

Candidate selection is development-only inside each outer fold. Grouped intent folds and repository
holdouts are the outer evaluation. Schema 25 reserves the last grouped fold as the explicit untouched
final test; its candidate is selected without those samples, and a missing or failing final fold blocks
promotion. Fit-all quality remains diagnostic: its promotion status is copied from the aggregated
excluded-fold evidence and can never make itself eligible. The Markdown report emits aggregate,
unweighted query-form, and repository holdout rows with candidate-versus-production guardrails.

The grid optimizes development `Recall@20`, then `Recall@10`, 4k context recall, and MRR. Each fold's
weights are evaluated unchanged on its excluded samples. Only after cross-validation does the report
fit a recommended deployment candidate on all available samples. Weight search limits each physical
channel to its top 200 candidates; ordinary production-variant measurements still use complete lists.
The benchmark evaluates the current production router unchanged and uses it as the baseline for objective
guardrails. Historical RRF remains an explicit diagnostic and rollback comparison.

Static weight search treats the four authored query forms as separate query-form-informed strata. Evidence-router
search deliberately combines all forms: it does not receive `identifier`, `searchPhrase`,
`naturalQuestion`, or `agentTask` labels. Search starts from 64 deterministic global scout points and a
six-candidate beam. The scout sequence is selectable with `PIX_BENCH_SCOUT_SEQUENCE=halton|sobol|random`
and defaults to `halton`; the selection is recorded in every artifact. Sobol uses a deterministic
Gray-code construction with direction numbers derived from primitive polynomials over GF(2) and makes no
global-optimality claim. The current search uses one-stage proxy promotion: each candidate pool is first scored on a
deterministic 25% proxy sample, stratified by repository and query form with a 32-sample minimum, then
up to eight beam widths are evaluated on the full development set. It is not called successive halving because
there is only one proxy fidelity stage. Schema 16 keeps one shared search
archive and selects objective-diverse candidates for `direct`, `reranker-top20`, and `reranker-top50`.
The full-quality elite cache protects the best exact candidates across coordinate passes. Dynamic base
weights range from 0.1 to 1 so a channel cannot be permanently deleted before its evidence is observed;
static ablations may still use zero. Per-channel score/agreement coefficients range from 0 to 1.
Identifier-shape and query-length slopes range from -1 to 1 so one query signal may boost one channel
while damping another. This bounded coarse-to-fine search avoids the combinatorial explosion of a full
20-parameter product; it is deterministic but does not claim a global optimum. Exact metric ties prefer
the lower-coefficient candidate. Each objective must remain within the configured 1% development
guardrail against the current Production router before it can be evaluated. Final promotion additionally
requires every configured outer strategy and every aggregate, query-form, and repository partition to
pass. Every failure records its strategy, fold, partition, metric, candidate value, baseline, tolerance,
and delta. If no candidate satisfies those guardrails, the artifact records
`promotionStatus: no-eligible-candidate`; the best non-eligible candidate remains diagnostic only.

Schema 25 adds deterministic grouped bootstrap intervals for paired candidate-minus-baseline deltas.
It also records exact-selection frequency across outer folds, the number and width of observed
single-coordinate perturbations, epsilon-neighbor fraction, and median/worst holdout drop. The search is
currently deterministic with one seed and restart; those counts are explicit rather than implying
unmeasured restart stability.

Schema 26 reports binary NDCG at 5, 10, 20, and 50 for raw query-form/repository/model rows and for
aggregate, fusion, and partitioned holdouts. The `direct` objective prioritizes NDCG@5, while the
`direct-recall-first` ablation retains the historical Recall@5-first priority under the same folds,
guardrails, and seeds. Both direct objectives retain Recall@20, Recall@50, and ContextRecall@4096 as
hard coverage guardrails. Reranker-top20 and reranker-top50 remain recall-first and retain the complete
Recall@5/10/20/50 plus ContextRecall@4096 guardrail set. The direct ablation selects from the same archive
without consuming another beam-diversity slot, preserving the original search budget.

Each router result also records a deterministic `random-scout` baseline using the same parameter grid and
global-scout budget. `Random R@20` and `Random Ctx@4k` show whether the structured search beats that
equal-budget random sample; the artifact records the effective seed and candidate count for reproduction.

The selected router is evaluated unchanged on the excluded intent fold or repository and compared
with static weights selected on the same development samples. Finer steps increase the number of
hypotheses, so holdout quality and coefficient stability matter more than fit-all quality.

Score separation is normalized within a channel ranking. Raw BM25 and cosine scores are never
compared across channels or embedding models. Empty channels receive zero weight; ambiguous rankings
can be downweighted but retain a floor so complementary evidence is not discarded blindly.
Schema 9's score geometry summarizes top-1/top-2, top-1/top-3, top-1/top-10, and top-3/top-20 gaps,
normalized score-curve area, plateau width, entropy, and effective candidate count. These components
form one scale-independent channel-confidence value; the router learns one non-negative geometry
influence coefficient per channel. The raw score curve is never compared across channels.
Schema 10 adds query-term coverage: BM25 coverage weighted by term IDF, exact full-identifier
coverage, and CamelCase constituent coverage. Each maps to the corresponding lexical channel, while
dense receives a neutral term-coverage value. Schema-10 reports include hold-outs and fit-all previews
for the two active fusion methods.
Schema 11 replaces the former aggregate agreement signal with symmetric pairwise agreement across all
six channel pairs, averaged over K=5, 10, and 20. The active full profile evaluates this signal with
Relative Score and DBSF.
Schema 12 adds dense confidence from the dense score distribution: top score relative to the median,
MAD-based robust deviation, and score-tail strength. It is evaluated with the same active fusion
matrix; model- and repository-specific calibration remains a later extension.
Schema 17 extends pairwise agreement to all ten pairs of the five benchmark channels and records a
benchmark-only Distill sparse channel. Production DBSF now consumes the same five-channel seam;
historical production RRF remains an explicit diagnostic benchmark baseline.

## Operating Procedure

Use `fixture` after changing benchmark logic or signal extraction. Use `corpus` after changing a
manifest, adding a repository, or changing gold targets. Use `develop` during signal iteration because
it runs F2LLM on all current repositories with grouped 3-fold and DBSF. Use `validate` before deciding
whether a signal generalizes; it adds grouped 5-fold and LORO. Use `full` for a milestone: it keeps one
selected model, evaluates all three fusion methods, and emits fit-all candidates plus active diagnostics.

For every schema, treat grouped and LORO hold-outs as the regression gate and fit-all as the candidate
preview. Compare each dynamic objective with the current Production router and its matching static baseline;
historical RRF is an optional diagnostic comparison. Do not
collapse direct retrieval and reranker candidate-pool objectives into one score. Record the winning
metrics, fit-all parameters, runtime, and any regressions in `benchmarks/BASELINE.md` before committing.

## Sparse Channel

The benchmark uses the production SparseEmbedder and production IndexStore. Variable-length token-weight
rows and the static IDF table are persisted in the migrated in-memory SQLite adapter for the duration of
the run; no benchmark Sparse encoder, scorer, or cache exists.

Schema 16 remains the historical production-RRF reference. Schema 19 keeps the existing corpora, folds,
fusion methods, and router objectives, adds the fixed equal-weight five-channel RRF baseline, and records
production Sparse timings separately. Reranker work stays out of scope until sparse retrieval has been
evaluated independently.

The regression sequence for the sparse channel is `bench:retrieval:fixture`, `bench:retrieval:corpus`,
`bench:retrieval:smoke`, `bench:retrieval:develop`, `bench:retrieval:validate`, and finally `full` for
the milestone comparison. Keep all existing models and production channels unchanged, compare dense or
sparse-only quality, active-fusion recall, context recall, indexing cost, memory, and query latency,
and preserve the pinned corpora. A new embedder is beneficial only when its hold-out gain justifies
its local cost; fit-all gains alone are not sufficient. Record unsupported devices or repositories
explicitly rather than silently changing token limits or corpus preparation for one model.

## Architecture Follow-Up

The benchmark reuses the main package for chunking, BM25, identifier indexing, all five physical
channels, fusion methods, evidence signals, model metadata, and embedder creation. It keeps exact
holdout bookkeeping, gold resolution, and search diagnostics local because those are evaluation
concerns rather than product query behavior.

`src/lib/retrieval/fusion.ts` is the production fusion seam. DBSF is the production default selected
from the current `search-priority` full evidence; RRF remains an explicit historical baseline. Relative
Score and DBSF consume the same `ChannelRankings` interface and are evaluated without reimplementing
encoders, persistence, or scoring. `src/lib/retrieval/evidence-router.ts` is likewise shared by production
configuration and benchmark evidence evaluation.

`benchmarks/retrieval/evaluation/optimization-profiles.ts` owns authored (`authored-seed`) profile seeds, and
`benchmarks/retrieval/evaluation/weight-search.ts` owns candidate search. Corpus checkout and preparation
live under `benchmarks/retrieval/corpus/`; native SQLite and worker execution live under
`benchmarks/retrieval/execution/`. A validated benchmark result is promoted to an explicit production
configuration; production does not discover or optimize its own profile. Router searches keep their beam
and archive state on the main thread; only candidate scoring crosses the worker seam, so independent jobs
share one queue without a second controller-worker protocol.

The remaining architectural follow-up is a diagnostic retrieval snapshot from `IndexStore` if future
benchmark work needs to inspect persisted channel evidence through the application boundary. Current
benchmark preparation still uses a temporary SQLite index so ablations retain raw rankings and exact
gold resolution.

The sparse proposal was GitHub issue #159; issue #15 is the older closed `pix index` E2E issue. Sparse
retrieval is now a production adapter, SQLite schema, and query channel. The benchmark deliberately
keeps profile seeds, optimizer search, holdout bookkeeping, and validation logic outside production.
The Apache-2.0 OpenSearch
v3 GTE comparison remains out of scope until the 67M Distill candidate has holdout evidence.

### Performance follow-up

In a local Windows CPU probe on a 1,414-chunk index, reading all Sparse postings took 154 ms
warm (median). The exact Dense scan took 6 ms. These are isolated SQL timings. After moving the
freshness check to file observations and contract metadata, the median warm `runQuery` time fell
from 231 ms to 25 ms on 120 TypeScript files (Node 24.15, CPU, MiniLM and Learned Sparse, nine
queries per variant). Unchanged queries went from one full snapshot load to zero. End-to-end CLI
and MCP timings are pending.

A cached six-repository benchmark artifact spent 2,983 of 3,293 seconds evaluating the evidence
router. With the optimized scoring core, a fixed batch of 128 candidates and 12 prepared samples
per candidate went from 2,108 to 3,668 candidates/s serially and from 3,319 to 5,580 candidates/s
with two workers (batch size 32). These are medians of seven alternating timings on Node 24.15
and a Ryzen 5 7600X. All rankings, scores, and ten metrics matched across 1,536 candidate-sample
pairs. The throughput gain for the full matrix is unmeasured.

Measure the current funnel with 1, 4, 6, and 11 workers on the same prepared samples before testing
a new search strategy. Record elapsed time, candidate-sample evaluations, worker CPU and queue
time, and peak RSS. Compare staged racing with the same scoring core and holdout quality rules.

## Metrics

- `Recall@5/10/20/50`: fraction of authored gold targets represented by at least one returned chunk.
- `Success@10/20`: whether all authored targets for the question are represented.
- `File R@1/5/10/20`: fraction of distinct gold files, or of needed parts, among the first K files. The ranked chunks pass
  through `groupByFile`, the same function that groups product results, so the first K entries are K
  distinct files.
- `File S@5/10/20`: whether every distinct gold file is among the first K files.
- `MRR`: reciprocal rank of the first relevant chunk; rank-sensitive but secondary for navigation.
- `ContextRecall@Budget`: gold recall after packing complete ranked chunks into 2k, 4k, 8k, or 16k
  estimated tokens.

File metrics say whether the right file is listed, not whether its shown line range contains the
gold symbol. Read them together with the chunk metrics. They appear only in the measurement rows and
the report. Weight search, objectives and guardrails do not read them.

Context tokens use the deterministic `ceil(UTF-8 bytes / 4)` estimator. These are not provider
thinking tokens and should not be presented as exact billing usage. The estimator isolates retrieval
output size without introducing an LLM or provider-specific tokenizer.

Each run writes ignored JSON and Markdown artifacts under `benchmarks/results`. JSON rows retain the
repository, revision, language, size, category, difficulty, query form, grouped fold, model, variant,
individual gold ranks, timing, and every metric. Schema 25 derives promotion from excluded folds and adds
exact blockers, grouped bootstrap uncertainty, and selection-stability evidence. It retains schema 24's
selectable router strategies, shared candidate-queue lifecycle, and
per-router candidate-pool initialization timings. Each artifact stores each authored query and its exact
file-qualified ground truth once, records productive Sparse timings, and adds
the fixed equal-weight RRF baseline. The Markdown report includes quality by query form,
marginal leave-one-channel-out contribution, cross-validation folds, Shapley values, and final fitted
weight candidates. Schema 10 artifacts also include static fusion holdouts, fit-all fusion candidates,
static-versus-dynamic router holdouts for each active fusion method, and the final router candidates
fitted across all query forms. The artifact additionally records current Production-router holdouts, Recall@50, the
objective-specific router summaries, and development guardrail status. The router's fusion method and
fit-all context metrics are recorded explicitly.

## Baseline Visualization

`benchmarks/plot-baseline.html` is a standalone HTML viewer for the schema progression recorded in
`benchmarks/BASELINE.md`. It plots the best grouped hold-out, LORO, and fit-all values per schema for
`R@10`, `R@20`, `R@50`, and `Context@4k`, split by model (MiniLM vs. BGE-small) so model swaps and
comparison-only runs stay visible. Open the file directly in a browser; it needs no build step,
server, or network access.

## Interpretation

Compare dense-only model deltas with the active DBSF and Relative Score candidates. If a stronger
embedder substantially improves dense-only quality but the gap collapses after fusion, the other
channels make the small default embedder less critical. Historical RRF rows remain reference-only and
are not included in routine profile runs.

Do not infer statistical significance from one repository or from the 15-question smoke corpus.
Expand the authored questions and preserve pinned revisions before making a product-wide claim.

The evidence router is shared by production and benchmark. Production currently uses DBSF with
weights adjusted to each query (ADR-0034 and ADR-0038); benchmark candidates remain experimental until grouped intent folds and
leave-one-repository-out show that their dynamic holdout quality improves or matches the current Production
router and matching static baseline without unacceptable context-recall regressions. A reranker
candidate objective is not evidence that a reranker itself is beneficial; evaluate reranker quality and
latency separately.
