# 0038: Coverage of the query, open word scores, and two signals

## Status

Accepted. Replaces the signals and coefficients of ADR-0034, and turns the lower rank of test files on by default. The
formula of ADR-0034 and the mean of the weights in a query over several projects stay.

## Context

BM25 and Sparse add up the hits of single words, so a chunk that repeats one word of a question can rank above a chunk
that has all of them. DBSF then limited every score to three standard deviations above the mean, and several very good
hits of a word score all became 1. The weights had 77 coefficients for eleven signals, and most signals did not help.
Test files repeat the words of the code they test, but lowering them was off, because it also moved answers in tests down.

## Decision

- **Coverage** is a new ranking of chunks. `rankCoverage` takes the share of the query's words that are in the text or
  path of a chunk, weights it by IDF, and squares it. Forms of an English word count as the same word. Words that only
  say how something is asked do not count. It adds no candidates, like a file signal, and reads the vocabulary of the
  BM25 index, so existing indexes stay valid.
- **Open scores.** The normalized scores of BM25 and Sparse have no upper limit (`OPEN_CHANNELS`).
- **Two signals.** Only `bm25Coverage` and `identifierLikelihood` adjust the weights. With coverage, this makes 24
  values, one of which is fixed.
- **Test files** rank lower by default, with the same factor of 0.9. A query with a word such as "test", "mock", or
  "fixture" does not lower them (`pathWeightsFor`).

## Evidence

The coefficients were fitted on 21 repositories with F2LLM. Five others with 50 new questions were left out of the fit:
Click, Gin, Gson, Hono, and jq. There, the objective of ADR-0034 rose by 2.2 points (95 % interval 0.1 to 4.6), and all
five gained. With Qwen3, which has no fit of its own, it rose by 2.3 points (0.6 to 4.0), and Click lost 1.2.

The parts are not equally certain. Each row compares two fits with F2LLM that differ in one part. A repository of the 21 is
measured with a fit that left it out:

| Part                        | All 26 repositories | Interval    | The five new ones |
| --------------------------- | ------------------: | ----------- | ----------------: |
| two signals instead of none |                 1.6 | 0.8 to 2.4  |               0.3 |
| lower test files            |                 1.0 | 0.7 to 1.3  |               1.7 |
| coverage                    |                 0.7 | 0.1 to 1.4  |              -0.2 |
| open scores                 |                 0.4 | -0.1 to 0.8 |              -0.1 |

[BASELINE.md](../../benchmarks/BASELINE.md#coverage-open-scores-and-lower-test-files) has all numbers.

- Coverage gains nothing on the five new repositories with F2LLM, but 0.9 points with Qwen3.
- Open scores are not proven. They stay because they gain a little overall, and no group of repositories lost
  more than the noise.
- All eleven signals were 0.1 points better than these two, which is within the standard error.

## Consequences

- `testFiles` is saved in `.pix/config.json`, so existing projects keep `lower: false` until `pix config --lower-tests on`.
- An answer that is only in a test can move down when the query does not say so.
- Coverage takes 4 ms per query with 7,600 chunks and 48 ms with 45,000.
- A change of the signals, of the normalization, or of coverage needs a new fit with `vp run bench:retrieval:router-fit`.
- With Qwen3, a right file comes first 3.8 points less often on the older, easier questions. Their objective stays the same.
- The five new repositories are used up. The next decision needs others.
