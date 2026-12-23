# 0025: Router weights per Dense model

## Status

Superseded by [ADR 0032](./0032-one-set-of-router-weights.md). Deviated from the promotion gate in ADR-0023, see below.

## Context

The production router was fitted for MiniLM. It gives BM25 almost the same base weight as Dense and adjusts
the weights with seven evidence signals. New projects now use F2LLM, a stronger Dense model. With the
MiniLM settings, F2LLM and Qwen3 Embedding miss targets in the top 20 that they find on their own.

## Decision

- `resolveRouterConfig` looks up settings by Dense model and falls back to the general configuration.
- F2LLM and Qwen3 Embedding get constant weights. The search covered all evidence signals and set every
  signal to zero for both models.
- All other Dense models keep their settings. For Jina v2 Code the new weights changed nDCG@5 and R@5
  by less than the uncertainty. Bekko was not measured.

| Dense model     | Identity | CamelCase | BM25 | Dense | Sparse |
| --------------- | -------: | --------: | ---: | ----: | -----: |
| F2LLM v2 80M    |      1.0 |       0.1 | 0.25 |   1.0 |   0.25 |
| Qwen3 Embedding |      0.3 |       0.1 |  0.1 |   1.0 |   0.25 |

## Evidence

300 queries on fd, FastAPI, t3code, beets, and alacritty, with OpenSearch v2 Mini as the Sparse encoder and
the `search-priority` query weights. Each row was fitted without the repository or the intents it was
scored on.

| Dense model | Router   | Validation         | nDCG@20 |  R@5 | R@20 | Context recall@4k |
| ----------- | -------- | ------------------ | ------: | ---: | ---: | ----------------: |
| F2LLM       | MiniLM's | -                  |    57.4 | 66.7 | 84.3 |              80.1 |
| F2LLM       | fitted   | leave one repo out |    59.1 | 68.8 | 90.1 |              83.6 |
| F2LLM       | fitted   | grouped 5-fold     |    58.3 | 70.5 | 90.1 |              84.1 |
| Qwen3       | MiniLM's | -                  |    56.6 | 64.3 | 85.0 |              76.9 |
| Qwen3       | fitted   | leave one repo out |    58.8 | 70.1 | 91.5 |              83.7 |
| Qwen3       | fitted   | grouped 5-fold     |    60.0 | 71.9 | 90.3 |              84.1 |

The gains in R@20 and context recall lie outside the bootstrap interval for both models. For F2LLM, the
gain in nDCG and, across repositories, in R@5 does not.

## Deviation from ADR-0023

The gate asks for a matrix release run in which no partition loses more than one point. The matrix covers
ONNX models only, so this fit used the same search on stored rankings. It reported no eligible candidate.
The folds split into partitions of about 15 queries, where a single lost query already costs six to eight
points. F2LLM had 8 such partitions and Qwen3 had 6, most of them in context recall. The maintainer
decided to refit the weights with this result known.

## Consequences

- The named runtime profiles never got settings of their own, so `--profile` was removed from queries.
- The queries are English, and the corpora were also used in earlier retrieval research. German queries
  and private repositories are untested.
- A new Dense preset needs its own fit or keeps the MiniLM settings.
