# 0032: One set of router weights for all Dense models

## Status

Accepted. ADR-0034 adjusts these weights to each query. Supersedes ADR-0025. Deviates from the promotion gate in ADR-0023.

## Context

ADR-0025 gave F2LLM and Qwen3 Embedding constant weights of their own. Bekko, Jina, and custom models kept the
configuration fitted for MiniLM, with seven evidence signals that change the weights per query. MiniLM is no
longer available since ADR-0031, and the chunker and the identifier index have changed since both fits.

## Decision

Every query uses the same constant weights, whatever the Dense model:

| Identity | CamelCase | BM25 | Dense | Sparse |
| -------: | --------: | ---: | ----: | -----: |
|      1.5 |       0.3 | 0.25 |   1.0 |   0.25 |

The signals stay in the code with an influence of zero, because the router search of the benchmark uses them.

## Evidence

419 queries per model from nine repositories. For all four models, R@5, R@20, and context recall at 4,096 tokens
are at least as high as before, and NDCG@20 is at most 0.2 points lower. These values are optimistic, because the
weights were chosen on the same queries. Chosen without the scored repository and model, R@5 changes by -0.2 points
for F2LLM, 1.8 for Qwen3, 1.7 for Bekko, and -0.4 for Jina. NDCG@20 drops by 0.9 points for F2LLM and Qwen3 and rises by 1.1
and 1.0 for the others.

So the gain is a simpler configuration at about the same quality, not a proven improvement for F2LLM. Some
repositories got worse. [BASELINE.md](../../benchmarks/BASELINE.md#one-set-of-weights-for-all-dense-models) lists them
with the complete table.

The matrix gate of ADR-0023 was not run. It compares candidates of the router search, and this change removes
fitted parameters instead of adding any.

## Consequences

- A new Dense model needs no fit of its own.
- Queries over several projects use the weights as well. The measurements cover single projects only.
- A router with signals, fitted again on top of these weights, was not better than constant weights on held-out
  repositories. The signals stay available for new models and questions.
- Only 21 of the 419 queries are German questions, or questions about German documents, from one repository.
