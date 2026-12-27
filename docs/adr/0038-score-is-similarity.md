# 0038: The score of a result is its similarity to the query

## Status

Accepted

## Context

`score` was the fused score of ADR-0019. DBSF maps the scores of each ranking by their distance from the mean of the
candidates, so the value only compares the candidates of one query. Users criticized that it says nothing on its own: with
F2LLM, the first result had a median of 0.87 when it was right and 0.75 when the query was about another repository.

A score has to make sense for a single result. The order of the results must not change.

## Decision

`score` is the cosine similarity of the result's own Dense vector to the query, from 0 to 1.

- It depends only on the text, the query, and the Dense model. Filters, path weights, grouping, other projects, and the reranker never
  change it.
- `rank` alone has the order. The fused scores that decide it stay internal.
- The value comes from the complete Dense ranking. A chunk that was found by its words can be beyond the 200 candidates of
  the fusion and still has its own similarity.
- A cosine of 0 or below is shown as 0. `searchDense` leaves such chunks out, and a negative value would not tell users more.
- TurboQuant returns approximate distances, so the scores are approximate as well. Reading the exact vectors again would cost another
  search for a difference of 0.016 at most in the measurement.
- The command line prints `similarity` instead of `score`, with two decimals. With the word "score", a higher value
  further down would look like a wrong order.
- JSON and MCP keep the field name `score`, because scripts read it. The schema calls it a similarity and says to order by `rank`.
- `rerankScore` stays separate, because its scale depends on the reranker.

## Options

[BASELINE.md](../../benchmarks/BASELINE.md#what-a-score-can-say) has the measurements, with ten repositories and four Dense models.

- **Fused score, only explained.** "Compare it only within this list" is true, but `rank` already says that.
- **Cosine of the first result, the others scaled by the ratio of their fused scores.** The values follow the rank. But from the
  second result on, a value depends on the first one: in fd, `src/cli.rs` had 0.65 as the second result for "How does fd skip ignored directories?"
  and 0.55 after the first file, `README.md`, was excluded. As an estimate of the similarity, the ratio is hardly better than a fixed
  factor.
- **Share of the query words that a result has.** Easy to explain and the same for all models. But a right first file has a
  median of 1.00 for a name and 0.29 for a question.
- **All channels, each as a share of its maximum.** Recognizes missing features best (0.94 to 0.96), but has the same problem: 0.77 for a name and
  0.18 for a question.
- **Reasons such as "name" or "5 of 8 words".** Not measured. Several values per result cost agents more tokens and do not help with
  questions that share no words with the code.
- **Calibrated probability.** No value tells right from wrong first files well (0.62 to 0.73). For real questions, the
  cosine was about the same with and without an answer.

## Evidence

A right first file has a higher cosine than the first result for a query about another repository in 94 to 97 % of the pairs. With the
fused score it was 78 to 79 %. For missing features the gain is not certain when only questions are compared, and right and
wrong first files are not told apart better than before.

## Consequences

- In 90 % of the queries, one of the first five results has a higher score than the one before it, in 15 to 28 % by more than 0.10.
  Sorting by `score` is worse than `rank`: among the first five, it puts a right file first for 54 to 59 instead of 63 to 67 % of the queries.
- Breaking for scripts that sort by `score`: the schema said that it defines the order without a reranker, and now only `rank`
  does. Name, type, and range of the field stay, but its values are lower, so a fixed threshold needs a new value as well.
- Scores are only roughly comparable between queries and projects, and not at all between Dense models.
- The score does not tell whether a text answers the query. An exact name can be right with a low score. It is no substitute for the rejected
  warning about weak results.
