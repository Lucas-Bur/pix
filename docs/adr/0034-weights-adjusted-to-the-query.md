# 0034: Weights adjusted to the query

## Status

Accepted. Adds to ADR-0032 and ADR-0033, and supersedes ADR-0021 for production.

## Context

Since ADR-0032, every query used the same weights, because no fitted router was better on repositories outside of its
fit. Those fits had 419 queries, and for 95 % of them a right file was already among the first five. New questions about
12 more repositories are harder: only 62 % of the needed files are among the first five for a plain question.

## Decision

`productionWeights` multiplies the base weight of each channel and file signal by
`exp(constant + sum(coefficient * signal))`. The signals are the ones that `buildRoutingEvidence` already computed. The
coefficients are in `SIGNAL_COEFFICIENTS` and are the same for every Dense model.

- The strongest effect is that BM25 and Sparse count more, and Dense less, when the index knows the words of the query.
- `mergeProjects` keeps the base weights. It has no term coverage, and nobody measured the factors there.
  In a query over several projects, the factors only decide which results each project contributes.
- The influences in `PRODUCTION_ROUTER_CONFIG` stay at zero. The beam search of the benchmark still uses them.
  Production does not read them, so a result of that search has to replace the coefficients, not add to them.

## Evidence

The values were fitted on 16 repositories. On four others, which were measured once at the end, the objective rose by 3.3
points (95 % interval 0.9 to 5.9) and the share of needed files among the first five from 74.1 to 77.7 %. The worst of
the four lost 0.3 points. [BASELINE.md](../../benchmarks/BASELINE.md#fit-with-harder-questions-and-gradient-descent) has
the method and all numbers.

A simpler change was tested as well: BM25 times 2, Sparse and the start of the file times 1.5, without signals. It gained
1.1 points on the four repositories, and its interval included zero.

## Consequences

- Queries like "Find the error class exposed for Schema failures" can get worse, because files that repeat the words
  move up. On the old questions, fd loses 2.4 points and effect-v4 loses 1.9.
- With Qwen3 the gain is smaller: 1.4 points on the new questions, and none on the old ones. A question without keywords
  loses 0.8 points there. Bekko has no measurable gain on the old questions and was not measured with the new ones.
- The signals and the normalization of the scores are part of the fit. A change to either needs a new fit.
- `vp run bench:retrieval:router-fit` repeats the fit with all questions of the benchmark.
