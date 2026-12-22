# Benchmark history

How the retrieval benchmark and its artifact schema changed over time. [README.md](./README.md) describes the
current state, [BASELINE.md](./BASELINE.md) the results.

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
benchmark database under `benchmarks/.cache/retrieval/v2/` for warm reuse. Dense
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
ignored `benchmarks/results/`. Benchmark Dense and Sparse vectors live under the
ignored `benchmarks/.cache/retrieval/v2/` cache; production indexes remain separate. See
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
Schema 33 adds file-level recall and success over the grouped result list and the variants `production`
(the fusion a product query uses for the selected Dense model) and `grep` (a text search baseline).
`benchmarks/corpus/question-types` holds further questions that `bench:retrieval:question-types` measures
by type. They are never part of router fitting, folds or guardrails.
