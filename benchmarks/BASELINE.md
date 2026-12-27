# Preliminary Retrieval Baseline

The schema-17 entries below are historical artifacts from the benchmark-owned Sparse implementation.
Current runs use the production SparseEmbedder and IndexStore.

## Coverage, open scores, and lower test files

Measured on 2026-12-27 for [ADR 0038](../docs/adr/0038-coverage-of-the-query.md), with the questions, the objective, and the
fit of [the section on harder questions](#fit-with-harder-questions-and-gradient-descent). Click, Gin, Gson, Hono, and jq
are new, with ten questions each. Their questions were written before looking at the code, and no fit has seen them.
Intervals are 95 % and resample the questions.

**Everything together**, against the version before it. All values are percentages:

| F2LLM                                   | Queries |    Objective | Files in first 5 | Files in first 10 |  First place |
| --------------------------------------- | ------: | -----------: | ---------------: | ----------------: | -----------: |
| five new repositories                   |     200 | 80.6 to 82.8 |     88.3 to 91.3 |      93.8 to 95.0 | 64.0 to 66.5 |
| 12 repositories of needed files, in fit |     720 | 73.2 to 77.3 |     77.9 to 81.8 |      86.8 to 89.4 | 57.6 to 64.4 |
| nine older question sets, in fit        |     419 | 85.8 to 86.5 |     93.7 to 95.0 |      96.9 to 96.7 | 62.5 to 62.5 |

On the five new repositories, the gain is 2.2 points (0.1 to 4.6): Gin 3.7, Gson 3.6, Click 1.8, Hono 1.3, and jq 0.8. The
largest loss on the older sets is 2.3 points on FastAPI.

Qwen3 uses the same coefficients without a fit of its own. Five of the 12 repositories of needed files were measured:
django-oscar, eshop, exposed, fullstack-fastapi, and leveldb.

| Qwen3                             | Queries |    Objective | Files in first 5 | Files in first 10 |  First place |
| --------------------------------- | ------: | -----------: | ---------------: | ----------------: | -----------: |
| five new repositories             |     200 | 84.6 to 86.9 |     92.0 to 96.0 |      97.3 to 97.3 | 67.5 to 69.0 |
| five repositories of needed files |     300 | 78.7 to 81.6 |     84.9 to 86.3 |      90.1 to 93.2 | 63.7 to 68.3 |
| eight older question sets         |     385 | 91.0 to 91.1 |     98.4 to 99.0 |      99.4 to 99.8 | 73.3 to 69.5 |

The gain on the five new repositories is 2.3 points (0.6 to 4.0), and Click loses 1.2. On the older sets, a right file comes
first 3.8 points less often, while the objective does not change.

**Each part alone**, in points of the objective with F2LLM. Each row compares two fits that differ in one part. The 21
older repositories are measured with a fit that left them out:

| Part                        | Older question sets | Needed files | Five new ones | All | Interval of all |
| --------------------------- | ------------------: | -----------: | ------------: | --: | --------------- |
| two signals instead of none |                 1.0 |          2.5 |           0.3 | 1.6 | 0.8 to 2.4      |
| lower test files            |                 0.2 |          1.4 |           1.7 | 1.0 | 0.7 to 1.3      |
| coverage                    |                 0.8 |          1.1 |          -0.2 | 0.7 | 0.1 to 1.4      |
| open BM25 and Sparse        |                 0.1 |          0.8 |          -0.1 | 0.4 | -0.1 to 0.8     |

The open scores are not proven, and coverage is not proven for the five new repositories. All variants were compared on
the older repositories first, so their gains there are a little too high.

**Test files.** Lowering them puts the right file first for 62.2 instead of 60.0 % of the queries. 29 queries have their
answer only in tests. The 22 of them that mention tests are not lowered. For the other seven, the objective falls from
83.5 to 77.0, and with a factor of 0.8 to 58.7. All other queries rise from 80.2 to 81.1, and with 0.8 to 81.8. So the
factor stays at 0.9. The 50 new questions have their answers only in production code, which favors lower test files.

## Path weights for test files (#205)

Measured on 2026-12-23 with `f2llm-v2-80m` and the 15 patterns that the guide recommended at that time, for a ranking
without signals for whole files. The variant `production` was ranked again with each factor, without a reranker. The answer is in production code for 75 queries:
the 15 `production-code` questions and the 60 queries of the T3 Code corpus, the only one of the six router
corpora with test files among its chunks. It is in a test file for the 17 `test-code` questions.

| Answer in  |  Factor |   R@1 |   R@3 |   R@5 |  R@10 | File R@1 | File R@3 | File R@5 | File R@10 |
| ---------- | ------: | ----: | ----: | ----: | ----: | -------: | -------: | -------: | --------: |
| production | 1 (off) | 53.3% | 69.3% | 77.3% | 88.0% |    68.0% |    90.7% |    93.3% |     97.3% |
| production |    0.95 | 58.7% | 69.3% | 77.3% | 88.0% |    73.3% |    90.7% |    94.7% |     97.3% |
| production |     0.9 | 58.7% | 70.7% | 78.7% | 89.3% |    77.3% |    90.7% |    94.7% |     98.7% |
| production |     0.8 | 58.7% | 72.0% | 80.0% | 90.7% |    77.3% |    90.7% |    96.0% |     98.7% |
| tests      | 1 (off) | 35.3% | 52.9% | 58.8% | 82.4% |    52.9% |    70.6% |    82.4% |    100.0% |
| tests      |    0.95 | 35.3% | 47.1% | 58.8% | 82.4% |    52.9% |    70.6% |    82.4% |    100.0% |
| tests      |     0.9 | 29.4% | 47.1% | 58.8% | 76.5% |    47.1% |    70.6% |    82.4% |    100.0% |
| tests      |     0.8 | 23.5% | 29.4% | 52.9% | 70.6% |    29.4% |    52.9% |    76.5% |     94.1% |

- With 0.95, the right file moved to rank 1 for 4 of the 75 production queries (3 of 30 intents), with 0.9 for 7 queries
  (6 intents). None lost rank 1.
- With 0.95, no test question lost its file rank 1, but one lost its place among the first three chunks. With 0.9, one of
  the 17 test questions also lost file rank 1, with 0.8 four did.
- The other 27 questions about code and documents kept their first file with every factor.

Even 0.95 moved one test answer down, so the default is an empty list. The 17 test questions are too
few to measure a small loss precisely, and 14 of them contain the word "test".

### Path weights with the current ranking

Measured on 2026-12-24 with `f2llm-v2-80m`, after the signals for whole files (ADR 0033) and the weights adjusted to the
query (ADR 0034). Both put the right file first more often by themselves, so lower test files gain less than above. A
query about tests has its answer only in files that `TEST_PATHS` matches. "First 5" counts queries with a right file there.

| Queries                                               |  Factor | Right file first | Right file in the first 5 |
| ----------------------------------------------------- | ------: | ---------------: | ------------------------: |
| production, the same 75 as above                      | 1 (off) |               55 |                        72 |
| production, the same 75 as above                      |     0.9 |               56 |                        72 |
| tests, the same 17 as above                           | 1 (off) |                9 |                        17 |
| tests, the same 17 as above                           |     0.9 |                8 |                        17 |
| production, 356 from six repositories of needed files | 1 (off) |              214 |                       316 |
| production, 356 from six repositories of needed files |    0.95 |              221 |                       317 |
| production, 356 from six repositories of needed files |     0.9 |              224 |                       320 |
| production, 356 from six repositories of needed files |     0.8 |              224 |                       321 |
| tests, 4 from the same repositories                   | 1 (off) |                4 |                         4 |
| tests, 4 from the same repositories                   |     0.9 |                4 |                         4 |
| tests, 4 from the same repositories                   |     0.8 |                3 |                         4 |

The six repositories are django-oscar, trpc, petclinic-ms, nowinandroid, leveldb, and umami. The queries come from 90
questions in four forms, so they are not independent. The patterns added to `TEST_PATHS` since the first measurement match
no indexed file of these corpora. In the complete file lists of the benchmark repositories they match 21 more files, all of
them in `e2e` folders.

## No warning for weak results

Measured on 2026-12-25. Idea: tell the user when probably nothing in the project answers a query. The test used 457 authored queries
for nine repositories, 351 queries from another of these repositories, and 64 questions about features that a repository does not have. A logistic regression
over the raw channel scores, the length of the query, and the number of chunks was fitted on eight repositories and
tested on the ninth.

| Signals                                           | Warned although the answer was in the first 5 | Highest rate in one repository | Warned for queries of another repository | Warned for missing features |
| ------------------------------------------------- | --------------------------------------------: | -----------------------------: | ---------------------------------------: | --------------------------: |
| best Dense score                                  |                                         2.8 % |                           10 % |                                     47 % |                        28 % |
| best Dense and Sparse score, query length, chunks |                                         2.5 % |                            8 % |                                     60 % |                        47 % |
| all                                               |                                         4.0 % |                           16 % |                                     75 % |                        76 % |

Pix has no such warning, because the result did not carry over to real use. For 15 real questions from a private project
to which pix had found nothing suitable, the second and a seven-signal variant warned at most once. Such questions use the
words of the project, so their scores look good. The variants also warned for 1 to 4 of the 4 German questions
about English code that pix had answered correctly.

## What a score can say

Measured on 2026-12-27 for [ADR 0039](../docs/adr/0039-score-is-similarity.md), with the ranking before ADR 0038. 576 authored queries for ten repositories
(fd, LevelDB, Petclinic, Alacritty, beets, tRPC, Now in Android, Umami, Django Oscar, and Wahllokalsystem), ranked with the
production fusion and grouped by file. For the first nine repositories, 360 queries of other repositories and 72 questions
about features that the repository does not have were added. No reranker, no path weights. "Right" means that the file is a needed one.
The script and the 72 questions are not in this repository, so nobody can repeat the measurement from here alone.

If a score is comparable between queries, right first results have higher scores than wrong ones and than the first results of
queries without an answer. The table has the probability of that for a random pair (AUC). 0.5 is chance, 1 is perfect. The four values are
F2LLM / Qwen3 / Bekko / Jina.

| Right first file against         |                          Pairs of | Fused score (before)  | Cosine (now)          | 95 % interval of the difference           |
| -------------------------------- | --------------------------------: | --------------------- | --------------------- | ----------------------------------------- |
| a query about another repository |        365 to 385 and 360 queries | .78 / .78 / .78 / .79 | .94 / .97 / .95 / .95 | above 0 for all four, at least .13        |
| the same, questions only         |           80 to 89 and 90 queries | .86 / .90 / .88 / .91 | .96 / .99 / .97 / .98 | above 0 for all four, at least .02        |
| a missing feature                |         365 to 385 and 72 queries | .75 / .81 / .78 / .81 | .89 / .91 / .90 / .91 | above 0 for all four, at least .05        |
| the same, questions only         |           80 to 89 and 72 queries | .82 / .88 / .85 / .88 | .84 / .91 / .90 / .93 | includes 0 for all four, from -.06 to .11 |
| a wrong first file               | 365 to 385 and 191 to 211 queries | .62 / .64 / .65 / .66 | .68 / .62 / .65 / .66 | includes 0 for all four, from -.07 to .12 |

- The cosine recognizes queries about another repository much better.
- For missing features, part of the gain comes from the mix of queries. All 72 are questions, while the right first files also
  come from names and keywords. For questions alone, the gain is not certain.
- It does not tell right from wrong first files better than before.

The intervals come from 1,000 samples of the questions, with all forms of a question together.

Other values that a result could show, with the same queries:

| Value                                                                                                                                      | Right or wrong first file | Right first file or missing feature | Right first file or other repository | Queries with a higher value further down the first 5 |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ----------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| share of the query words in the text, by rarity                                                                                            | .65 / .65 / .65 / .67     | .83 / .86 / .84 / .84               | .87 / .86 / .87 / .87                | 76 to 78 %                                           |
| all channels as a share of their maximum, base weights                                                                                     | .69 / .67 / .69 / .73     | .94 / .95 / .95 / .96               | .95 / .96 / .95 / .97                | 76 to 79 %                                           |
| all channels and the start of the file as a share of their maximum, weights of the query divided by the standard deviation of each ranking | .68 / .67 / .68 / .71     | .89 / .86 / .89 / .90               | .91 / .91 / .91 / .93                | 62 to 66 %                                           |
| cosine of the result (chosen)                                                                                                              | .68 / .62 / .65 / .66     | .89 / .91 / .90 / .91               | .94 / .97 / .95 / .95                | 90 to 91 %                                           |
| cosine of the first result, others by the ratio of their fused scores                                                                      | .68 / .62 / .65 / .66     | .89 / .91 / .90 / .91               | .94 / .97 / .95 / .95                | 0 %                                                  |

- The shares depend on the form of the query. Median for right first files with F2LLM:

  | Value                               | Name | Keywords | Question | All three |
  | ----------------------------------- | ---: | -------: | -------: | --------: |
  | fused score                         | 0.77 |     0.92 |     0.87 |      0.87 |
  | share of the query words            | 1.00 |     0.65 |     0.29 |      0.34 |
  | share of all channels, base weights | 0.77 |     0.26 |     0.18 |      0.24 |
  | cosine                              | 0.51 |     0.55 |     0.46 |      0.52 |

- The cosine is only roughly comparable. Its medians per repository are between 0.39 and 0.56 with F2LLM and between 0.59 and
  0.72 with Qwen3.
- In 15 to 28 % of the queries, a result among the first five has a cosine more than 0.10 above the one before it.
- Sorting the first five results by the cosine puts a right file first for 54 to 59 % of the queries, instead of 63 to 67 % by rank.
- The ratio of the fused scores estimates the cosine of the results 2 to 5 hardly better than a fixed factor per model.
  Median error: .060 and .070 with F2LLM, .058 and .060 with Qwen3, .054 and .052 with Bekko, .059 and .064 with Jina.

Cosine of the first result, median with the range of the middle 90 %:

| Dense model | Right first file   | Wrong first file   | Missing feature    | Other repository   |
| ----------- | ------------------ | ------------------ | ------------------ | ------------------ |
| F2LLM       | 0.51 (0.28 - 0.69) | 0.42 (0.24 - 0.62) | 0.29 (0.14 - 0.43) | 0.24 (0.12 - 0.40) |
| Qwen3       | 0.67 (0.50 - 0.80) | 0.62 (0.49 - 0.78) | 0.49 (0.34 - 0.63) | 0.42 (0.29 - 0.55) |
| Bekko       | 0.57 (0.40 - 0.71) | 0.52 (0.39 - 0.63) | 0.39 (0.25 - 0.53) | 0.37 (0.26 - 0.48) |
| Jina        | 0.59 (0.39 - 0.74) | 0.52 (0.33 - 0.68) | 0.36 (0.21 - 0.54) | 0.32 (0.17 - 0.50) |

The fused score had 0.87, 0.83, 0.79, and 0.75 with F2LLM. A fixed limit does not work: with F2LLM, 12 % of the right first files
for a name and 13 % of those for a question are below 0.3.

**Real questions.** The 29 real questions behind [No warning for weak results](#no-warning-for-weak-results) were asked in three private
projects each. The best first cosine had a median of 0.40 for the 14 questions with an answer and 0.38 for the 15 without,
so it cannot say that an answer is missing. German questions about English code are rare here: 6 right first files with F2LLM,
with a median cosine of 0.39.

**Order and stability.** For 172 queries on the whole repositories of fd, beets, LevelDB, and Petclinic, 2.0.0 and the build with the cosine returned the
same results in the same order: 48 without options, 48 with `--no-group`, `--ignore-path`, or `--only-path`, 16 in four
projects, 22 with path weights, 22 with the managed reranker, and 16 with TurboQuant. Of these, 6 with path weights and 6 with the
reranker covered two projects. A result that also appeared without options had exactly the same score each time. Only
TurboQuant differed, by at most 0.016. In a linked worktree with a base index, 60 results had the scores of the main checkout.

## Signals for whole files

Measured on 2026-12-23 with the variant `production`, no reranker. 328 questions: the router corpora without Effect, and
the question types of the same repositories. "Before" has no file signals, "names" adds the
[import names](../docs/adr/0033-ranking-signals-for-whole-files.md) with a weight of 0.2, and "both" also the vector for the start of each file.

| Dense model | Corpus    | File R@1 before | names | both | R@5 before | names | both | NDCG@20 before | names | both |
| ----------- | --------- | --------------: | ----: | ---: | ---------: | ----: | ---: | -------------: | ----: | ---: |
| F2LLM       | Alacritty |            66.7 |  68.3 | 71.7 |       91.7 |  86.7 | 90.0 |           77.3 |  79.2 | 80.6 |
| F2LLM       | beets     |            65.2 |  63.8 | 68.1 |       69.6 |  72.5 | 73.9 |           62.9 |  63.8 | 64.8 |
| F2LLM       | FastAPI   |            58.3 |  58.3 | 60.0 |       82.5 |  78.3 | 71.7 |           68.6 |  67.2 | 67.3 |
| F2LLM       | fd        |            75.8 |  77.3 | 80.3 |       78.8 |  80.3 | 78.8 |           69.7 |  69.3 | 69.8 |
| F2LLM       | T3 Code   |            68.5 |  74.0 | 74.0 |       75.3 |  76.7 | 79.5 |           72.6 |  73.5 | 74.5 |
| F2LLM       | all five  |            67.1 |  68.6 | 71.0 |       79.1 |  78.7 | 78.7 |           70.1 |  70.5 | 71.3 |
| Qwen3       | Alacritty |            70.0 |  71.7 | 73.3 |       81.7 |  83.3 | 83.3 |           73.4 |  73.7 | 74.9 |
| Qwen3       | beets     |            69.6 |  71.0 | 68.1 |       75.4 |  76.8 | 76.8 |           64.9 |  65.8 | 66.3 |
| Qwen3       | FastAPI   |            68.3 |  70.0 | 75.0 |       84.2 |  80.8 | 80.0 |           74.3 |  72.3 | 74.0 |
| Qwen3       | fd        |            72.7 |  81.8 | 80.3 |       81.8 |  80.3 | 80.3 |           70.9 |  73.3 | 72.2 |
| Qwen3       | T3 Code   |            71.2 |  79.5 | 80.8 |       82.2 |  84.9 | 83.6 |           72.6 |  74.6 | 75.0 |
| Qwen3       | all five  |            70.4 |  75.0 | 75.6 |       80.9 |  81.3 | 80.8 |           71.1 |  71.9 | 72.4 |

One question is 1.4 to 1.7 points of a corpus, so single rows say little. The loss of R@5
on FastAPI is the largest one: 10.8 points with F2LLM and 4.2 with Qwen3. The prototype lost the same.
Only `--no-group` shows this loss, because several chunks of one file fill the first five places. The
[ADR](../docs/adr/0033-ranking-signals-for-whole-files.md#evidence) has the numbers for grouped results.

### Whole repositories with the built CLI

Measured on 2026-12-23 with F2LLM. `pix index` read the whole repository including tests and documentation, except the
translations of FastAPI, and `pix mcp` answered 286 questions with the default grouping by file. "Before" is 1.2.0.
R@1 and R@5 count the right files among the first one and five results.

| Repository            | Questions | R@1 before | after | R@5 before | after |
| --------------------- | --------: | ---------: | ----: | ---------: | ----: |
| fd                    |        66 |       66.7 |  77.3 |       89.4 |  90.9 |
| Alacritty             |        60 |       68.3 |  70.0 |       95.0 |  95.0 |
| beets                 |        69 |       50.7 |  58.0 |       76.8 |  84.1 |
| FastAPI               |        60 |       33.3 |  46.7 |       66.7 |  66.7 |
| Wahllokalsystem       |        21 |       38.1 |  38.1 |       57.1 |  52.4 |
| cloud-platform        |         5 |       20.0 |  20.0 |       80.0 | 100.0 |
| OpenAPI specification |         5 |       40.0 |  40.0 |       60.0 |  60.0 |
| all                   |       286 |       52.8 |  60.1 |       79.7 |  81.8 |
| all, with reranker    |       286 |       42.7 |  43.4 |       79.7 |  81.5 |

The 95 % interval of the gain in R@1 is 2.7 to 12.8 points without the reranker. The gain in R@5 could be chance (-1.4 to
5.2). The managed reranker with 20 candidates puts the right file first less often than pix without it, in both versions.

## Measurements of 2026-12-23

One-off measurements with the production adapters and fusion, no reranker. Unless stated otherwise they use
F2LLM and the four query forms of the original corpora. "Budget 4k" is the recall within 4,096 estimated
tokens of returned text. It is the fairest column when chunks differ in length.

### Chunk length per Dense model

300 queries on fd, alacritty, beets, FastAPI, and T3 Code. Sparse sees at most its 512 tokens of a chunk.

| Dense model |  Tokens |  R@5 | Budget 2k | Budget 4k | Budget 8k |
| ----------- | ------: | ---: | --------: | --------: | --------: |
| F2LLM       |     128 | 70.7 |      83.2 |      89.7 |      94.8 |
| F2LLM       |     256 | 74.0 |      83.0 |      88.3 |      93.5 |
| F2LLM       |     384 | 77.0 |      81.0 |      89.8 |      94.0 |
| F2LLM       | **512** | 78.8 |      80.0 |      89.8 |      94.3 |
| F2LLM       |     768 | 79.7 |      74.7 |      86.2 |      95.0 |
| F2LLM       |    1000 | 84.2 |      75.3 |      86.2 |      93.7 |
| Qwen3       |     128 | 65.2 |      84.0 |      91.8 |      95.7 |
| Qwen3       |     256 | 71.8 |      84.0 |      89.5 |      96.7 |
| Qwen3       | **512** | 82.2 |      83.2 |      91.5 |      97.5 |
| Qwen3       |    1000 | 88.2 |      79.2 |      88.7 |      95.0 |
| Jina v2     |     128 | 62.0 |      78.3 |      85.3 |      90.8 |
| Jina v2     |     256 | 62.3 |      76.2 |      85.3 |      89.3 |
| Jina v2     | **512** | 72.2 |      73.8 |      87.2 |      93.2 |
| Jina v2     |    1000 | 79.8 |      69.5 |      81.2 |      90.5 |
| Bekko       |     128 | 58.0 |      77.3 |      83.0 |      89.5 |
| Bekko       |     256 | 66.2 |      76.8 |      85.5 |      90.3 |
| Bekko       | **512** | 73.0 |      73.8 |      86.3 |      92.8 |
| Bekko       |    1000 | 82.3 |      70.2 |      82.3 |      90.0 |

512 tokens are best or within half a point of the best for every model at 4k, and create a quarter of the
chunks that 128 tokens do. Longer chunks raise R@5 only because each result returns more text.

### Path and enclosing names in front of a chunk

300 queries. The text for the models started with the path, or the path and the names of the enclosing
classes and functions. Fused R@5 went from 74.2 to 74.0 and 73.5, Dense R@20 from 91.5 to 87.5. Not adopted.

### Weights of the rankings after the chunker and identifier fixes

419 queries, original corpora and question types. A grid of 480 weight combinations was fitted without the
repository it was scored on. F2LLM: R@5 72.1 to 71.7, NDCG@20 64.5 to 63.5. Qwen3: 75.2 to 76.1 and 67.2 to
66.2. A fit over all four Dense models later replaced these weights, see below.

| F2LLM, current weights |  R@5 | R@20 | NDCG@20 | Budget 4k |
| ---------------------- | ---: | ---: | ------: | --------: |
| all five rankings      | 72.1 | 89.4 |    64.5 |      84.7 |
| without Identity       | 68.5 | 88.2 |    60.5 |      83.2 |
| without CamelCase      | 71.1 | 89.1 |    62.7 |      84.2 |
| without BM25           | 71.1 | 89.1 |    64.2 |      84.1 |
| without Sparse         | 71.5 | 89.1 |    63.8 |      83.9 |
| without Dense          | 68.1 | 82.0 |    57.6 |      76.0 |
| only Dense             | 61.8 | 85.3 |    48.8 |      77.8 |

### One set of weights for all Dense models

419 queries per model: the six router corpora and the question types. "Before" is the configuration per model
from ADR 0025. "Shared" is Identity 1.5, CamelCase 0.3, BM25 0.25, Dense 1, Sparse 0.25 for every model, chosen from
192 combinations on all models and queries. "Held out" repeats that choice for each repository and model without
using either of them. Intervals are 95% bootstrap intervals over intents for the difference to "before".

| Dense model | Weights  |  R@5 | R@20 | NDCG@20 | Budget 4k | Interval R@5 | Interval NDCG@20 |
| ----------- | -------- | ---: | ---: | ------: | --------: | -----------: | ---------------: |
| F2LLM       | before   | 72.2 | 89.4 |    64.4 |      84.7 |              |                  |
| F2LLM       | shared   | 73.9 | 90.2 |    64.4 |      86.2 |  -0.6 to 4.0 |      -1.3 to 1.3 |
| F2LLM       | held out | 72.0 | 90.0 |    63.5 |      85.2 |  -3.2 to 2.3 |      -2.3 to 0.4 |
| Qwen3       | before   | 75.3 | 92.4 |    67.0 |      87.9 |              |                  |
| Qwen3       | shared   | 77.7 | 92.6 |    66.8 |      88.7 |  -0.1 to 4.8 |      -1.7 to 1.1 |
| Qwen3       | held out | 77.1 | 92.0 |    66.1 |      87.7 |  -0.5 to 4.0 |      -2.5 to 0.5 |
| Bekko       | before   | 71.8 | 88.9 |    61.9 |      83.5 |              |                  |
| Bekko       | shared   | 74.2 | 89.5 |    63.2 |      84.0 |   0.3 to 4.7 |       0.1 to 2.4 |
| Bekko       | held out | 73.5 | 89.5 |    63.0 |      84.2 |  -0.5 to 3.9 |       0.0 to 2.2 |
| Jina v2     | before   | 73.3 | 88.3 |    60.6 |      83.5 |              |                  |
| Jina v2     | shared   | 73.6 | 90.2 |    62.3 |      84.6 |  -2.7 to 3.2 |       0.4 to 2.9 |
| Jina v2     | held out | 72.9 | 89.0 |    61.6 |      84.4 |  -3.9 to 3.0 |      -0.5 to 2.5 |

The intervals of the "shared" rows are optimistic, because the weights were chosen on the same queries. For F2LLM
there is no proven gain: R@5 improved for 16 queries and dropped for 8. Some groups got worse, each interval without
a correction for the number of groups:

- F2LLM: NDCG@20 on FastAPI by 3.4 points (-7.3 to 0.1) and on alacritty by 2.2, R@5 on the 59 question types from
  57.6 to 52.5.
- Qwen3: on beets NDCG@20 by 3.3 points (-6.7 to -0.1) and R@5 by 5.8.
- Bekko: context recall of the search phrases by 5.6 points (-11.1 to -1.1).

### Router signals on top of the shared weights

419 queries per model. "Fitted" rows searched 1,200 configurations without the repository they were scored on, once
with the five weights only and once with all seven signals as well. Intervals are for the mean of R@5, NDCG@20, and
Budget 4k against the shared weights.

| Dense model | Configuration                 |  R@5 | NDCG@20 | Budget 4k |     Interval |
| ----------- | ----------------------------- | ---: | ------: | --------: | -----------: |
| F2LLM       | shared weights                | 73.9 |    64.4 |      86.2 |              |
| F2LLM       | router with the MiniLM values | 70.8 |    63.6 |      83.5 | -3.5 to -0.9 |
| F2LLM       | fitted weights                | 72.7 |    64.3 |      85.7 | -1.2 to -0.1 |
| F2LLM       | fitted router                 | 73.9 |    64.1 |      85.9 |  -0.8 to 0.4 |
| Bekko       | shared weights                | 74.2 |    63.2 |      84.0 |              |
| Bekko       | router with the MiniLM values | 71.8 |    61.9 |      83.5 |  -2.8 to 0.1 |
| Bekko       | fitted weights                | 74.7 |    62.3 |      84.5 |  -0.8 to 0.9 |
| Bekko       | fitted router                 | 74.0 |    62.3 |      84.0 |  -1.2 to 0.5 |
| Qwen3       | shared weights                | 77.7 |    66.8 |      88.7 |              |
| Qwen3       | router with the MiniLM values | 74.1 |    65.1 |      85.8 | -4.0 to -1.5 |
| Qwen3       | fitted weights                | 77.0 |    66.6 |      87.2 |  -1.7 to 0.0 |
| Qwen3       | fitted router                 | 75.4 |    66.1 |      87.5 | -2.3 to -0.6 |

The shared weights were chosen on these queries, so compare the two fitted rows: the router is not better than constant
weights for any model. Separate weights for each query form, with the form known, did not help reliably either.

### Joint search of weights, file signals, and router signals

419 queries per model. CMA-ES searched 7 constant weights, the 42 parameters of the router with file signals, or 88
parameters with interactions between channels. The value is the mean of File R@1, File R@5, R@5, NDCG@20, and Budget 4k,
in points against the production weights. Each cell is the best of three to five strengths of L2 regularization towards
these weights, so the values are optimistic. "Training" is the range over models for the fit to all queries.

| Dense model             | Constant weights |     Router | With interactions |
| ----------------------- | ---------------: | ---------: | ----------------: |
| F2LLM, held out         |             -0.5 |       -0.7 |              -1.1 |
| Qwen3, held out         |              0.3 |       -0.2 |               0.9 |
| Bekko, held out         |              0.4 |        0.1 |               0.5 |
| Jina v2, held out       |             -0.6 |       -0.8 |              -0.2 |
| all, one configuration  |             -0.5 |       -0.7 |              -0.2 |
| training, single models |       1.0 to 1.5 | 1.3 to 2.1 |        1.6 to 4.3 |

No 95% interval of a held-out gain excludes zero. The search finds better values for known queries, and they do not carry over to
other repositories. The production weights stay.

### Fit with harder questions and gradient descent

The search above was repeated with 480 queries from eight more repositories and another objective. This time the router
helped on repositories it was not fitted to, and [ADR 0034](../docs/adr/0034-weights-adjusted-to-the-query.md) made it
the default.

**Questions.** 180 new questions about 12 repositories, each asked as a question, as keywords, as a guessed name, and as
all three together. An answer has one or more parts. All parts are needed, and each part can name several files of which
one is enough. The guesses came from an agent that saw neither the code nor the answers. They are in
`benchmarks/corpus/needed-files`.

**Objective.** 30 % share of needed files in the first 5, 15 % all needed files in the first 5, 25 % share in the first
10, 20 % NDCG@20 of the chunks, and 10 % a needed file in first place. The percentages are a choice, not a measurement.

**Fit.** The fused score is a weighted sum, so the gradient of a smoothed objective is known. L-BFGS needs about 40
steps for 87 parameters. Leaving out each of 16 repositories once takes 1 to 2 seconds. CMA-ES needed 20,000
evaluations per fit. Twelve random starts, a temperature schedule, and Adam with a cyclic step size gave the same result
within the standard error. The shipped values are the mean of 40 fits to resampled repositories and questions.

Points against the constant weights, with F2LLM:

| Repositories                                   | Queries | Objective | Files in first 5 | Files in first 10 | First place | Worst repository |
| ---------------------------------------------- | ------: | --------: | ---------------: | ----------------: | ----------: | ---------------: |
| each of 16 left out of its fit                 |     839 |       1.5 |              0.9 |               0.8 |         3.4 |             -2.4 |
| langfuse, not in the fit                       |      60 |       6.4 |              6.1 |              10.3 |         1.7 |                - |
| trpc, django-oscar, petclinic-ms, eshop, final |     240 |       3.3 |              3.6 |               2.2 |         5.0 |             -0.3 |

The last row was measured once, after the rule for acceptance was set. Its 95 % interval for the objective is 0.9 to
5.9. The new questions gain more than the old 419 queries, which gain 0.5 points and lose up to 2.4 on fd.

Other Dense models use the same values without a fit of their own. On the old queries, the objective changes by -0.1
points for Qwen3, -0.3 for Bekko, and 1.7 for Jina, none of them outside the noise.

The table comes from a prototype. `vp run bench:retrieval:router-fit` is the same method without duplicate signals, so it
has 77 instead of 87 parameters. With all 21 repositories and 1,139 queries, it gains 2.2 points on a repository that is
left out of its fit (standard error 0.6, worst -3.0 on fd). The shipped values gain 2.5, but 16 of the 21 were in their fit.
More repositories did not lead to better values, so the shipped ones stay.

**Qwen3 with the new questions.** The shipped values gain 1.4 points (95 % interval 0.3 to 2.4) for 660 queries about 11 of
the 12 repositories. langfuse was not measured. F2LLM gains 3.5 on the same repositories.

| Qwen3, new questions         | Objective |
| ---------------------------- | --------: |
| keywords                     |       2.6 |
| question, keywords, and name |       2.0 |
| guessed name                 |       1.8 |
| question alone               |      -0.8 |

Most of it is the first place, which rises by 3.5 points, while the share of files in the first 5 rises by 0.6. Over all
20 repositories, a fit with the rankings of Qwen3 gains 0.3 to 0.5 points on a repository left out, and the shipped values
gain 0.8 (standard error 0.5). Separate values for Qwen3 are therefore not worth it.

### Tuning for one project

A project could get its own coefficients: start from a fit without this project, and fit again with questions about it.
Tested on each of the 16 repositories with 5-fold validation, F2LLM, points of the objective against the shared values:

| Fitted per project | Penalty for leaving the shared values | Mean gain | Standard error | Worst repository |
| ------------------ | ------------------------------------: | --------: | -------------: | ---------------: |
| constants only     |                                  0.01 |      -0.2 |            0.3 |             -3.3 |
| constants only     |                                   0.3 |       0.0 |            0.1 |             -0.8 |
| all values         |                                  0.01 |      -0.4 |            0.4 |             -3.3 |
| all values         |                                   0.3 |      -0.2 |            0.2 |             -3.1 |

A repository had 4 to 23 questions for its fit, most had 12. With 3, 6, or 10 questions the result is the same. Fitting and
measuring on the same questions of the 14 larger repositories is the upper limit for this many questions, and it gains
only 1.2 points with constants and 2.6 with all values. The shared fit already gains 1.5 on repositories that it has not
seen. pix therefore has no tuning per project.

### Wording of the query

149 intents from nine repositories. An LLM saw only the natural question and wrote keywords and a likely name without
access to the code. It guessed the exact name for 91 intents, partly because it knows these projects, so the table has the
other 58. "Value" is the mean of the five metrics above.

| F2LLM                                        | File R@1 | File R@5 | Value against the question |
| -------------------------------------------- | -------: | -------: | -------------------------: |
| question                                     |     50.0 |     86.2 |                            |
| keywords                                     |     48.3 |     96.6 |         4.4 (-3.3 to 12.4) |
| question and keywords in one text            |     56.9 |     93.1 |          7.6 (1.9 to 14.1) |
| with the name as well                        |     55.2 |     98.3 |         10.1 (3.5 to 17.1) |
| with the name in backticks                   |     56.9 |     96.6 |         11.9 (4.5 to 18.9) |
| three separate searches with averaged scores |     56.9 |    100.0 |         11.3 (3.4 to 18.8) |

Three averaged searches with Qwen3 gained 8.2 points (0.0 to 16.4). One text was not measured with it. Backticks only matter for names
that look like prose, such as `sanitize`: 8.9 points (4.7 to 13.1) for 38 of all 149 intents, and none for the other 111. The description
of the MCP tool therefore asks for all three in one query.

### File level and import graph

Three models with 419 queries each, added to the shared weights. "File R@1" is the share of queries whose best result is the
right file.

| Added signal                                        |  R@5 | NDCG@20 | File R@1 | Interval File R@1 |
| --------------------------------------------------- | ---: | ------: | -------: | ----------------: |
| none                                                | 75.3 |    64.8 |     64.0 |                   |
| mean of the chunk vectors of the file, factor 0.3   | 75.3 |    65.3 |     66.1 |        0.4 to 4.0 |
| embedding of path and start of the file, factor 0.3 | 75.9 |    65.6 |     66.5 |        0.7 to 4.7 |

The factor was chosen on the same queries; 0.2 and 0.5 give similar values. For the import graph, the best, the mean, and the top three
scores of neighbouring files and the number of imports of a file were tried. None helped on held-out repositories. The
questions ask for one place in the code, so they do not measure questions such as "who uses X".

### Parameters without a measurable effect

F2LLM, 300 queries on five repositories, unless stated otherwise.

- **BM25 k1 and b.** 25 combinations with k1 from 0.4 to 2 and b from 0 to 1. Fused R@5 stayed between 79.2 and 80.2, and
  the best combination of the other repositories did not improve the held-out one. BM25 keeps 1.5 and 0.75.
- **Candidates per ranking.** Depths of 50, 100, and 200 differ by less than their intervals. With 350 and 500, NDCG@20
  drops by 1.1 and 1.6 points. The depth stays 200.
- **File order from several chunks.** Adding 10 to 50% of the scores of further chunks to the best one of a file did not
  raise the file MRR for F2LLM (119 queries) or Bekko (314 queries).

### F2LLM and Qwen3 on the question types

59 questions, one run each.

| Question type          | Questions | F2LLM R@5 | Qwen3 R@5 | F2LLM File R@5 | Qwen3 File R@5 |
| ---------------------- | --------: | --------: | --------: | -------------: | -------------: |
| `german-question-code` |         6 |        33 |        67 |             50 |            100 |
| `german-question-docs` |         5 |        60 |        60 |             80 |             80 |
| `near-duplicate-class` |         6 |        17 |        33 |             33 |             33 |
| `document-version`     |         5 |        80 |       100 |            100 |            100 |
| `production-code`      |        15 |        40 |        40 |             93 |             87 |
| `test-code`            |        17 |        65 |        88 |             82 |             94 |
| `outdated-document`    |         5 |       100 |       100 |            100 |            100 |
| all                    |        59 |        54 |        68 |             80 |             86 |

Indexing 541 chunks of `spf13/cobra` took 18 to 19 s with F2LLM and 23 to 28 s with Qwen3 on an RTX PRO 2000
laptop GPU. Queries took 0.3 to 0.4 s with both. CPU times were not measured.

## Question types with F2LLM (#206)

`vp run bench:retrieval:question-types` on 2026-12-22 with `f2llm-v2-80m`, 36 questions, artifact
`question-types-2026-12-22T22-55-47.165Z.json`. `pix` is the variant `production` without a reranker.
File columns count distinct files after grouping. Without a cache, most of the time goes into embedding
about 3,000 chunks on an RTX PRO 2000 laptop GPU (220 s when nothing else ran).

| Question type          | Questions | pix R@5 | grep R@5 | pix R@20 | grep R@20 | pix File R@5 | grep File R@5 |
| ---------------------- | --------: | ------: | -------: | -------: | --------: | -----------: | ------------: |
| `german-question-code` |         6 |   33.3% |    33.3% |    50.0% |     33.3% |        50.0% |         33.3% |
| `german-question-docs` |         5 |   60.0% |    40.0% |    60.0% |     80.0% |        80.0% |         60.0% |
| `near-duplicate-class` |         6 |   16.7% |     0.0% |    50.0% |     16.7% |        33.3% |         50.0% |
| `document-version`     |         5 |   80.0% |    80.0% |   100.0% |     80.0% |       100.0% |        100.0% |
| `production-code`      |         4 |   25.0% |    25.0% |    50.0% |     50.0% |        75.0% |         25.0% |
| `test-code`            |         5 |   60.0% |    40.0% |   100.0% |     80.0% |        80.0% |         80.0% |
| `outdated-document`    |         5 |  100.0% |   100.0% |   100.0% |    100.0% |       100.0% |        100.0% |
| all                    |        36 |   52.8% |    44.4% |    72.2% |     61.1% |        72.2% |         63.9% |

One question moves a type by 17 to 25 points, so the rows locate problems and do not prove differences.
Three results are worth following up:

- German questions about code found the answer in fd among the first two chunks twice out of four and in
  Wahllokalsystem not at all (ranks 373 and 324), where German documentation competes with the code.
- The three near-duplicate questions about Wahllokalsystem rank between 141 and 330. The German class
  names are compounds such as `FortsetzungsUhrzeitService`, and the questions use other word forms.
- The current decision is always among the first four chunks, but comes first for only one question out
  of five.

## Schema 31: Local Sobol Clouds And Stability-Aware Selection

Schema 31 adds the router-search v2 knobs from #188 without changing the default shape:
`PIX_BENCH_LOCAL_CLOUD_POINTS` (default 0, disabled) samples deterministic Sobol cloud points per
elite within +/- `PIX_BENCH_LOCAL_CLOUD_RADIUS` (default 1) discrete levels around the final beam,
and every selected archive candidate now records its local-stability tie-break
(`selectionStability`: single-coordinate neighbour count, epsilon-neighbour fraction, plateau width)
while candidates within measurement noise of the objective leader are reordered towards locally
stabler picks first.

Both fd-develop runs below share the pinned corpus, MiniLM model, Halton scouts (64), beam schedule,
and 11 native worker threads; run A is the unchanged default, run B enables the v2 shape
(`successive-halving`, corner hypotheses, 64-point radius-1 cloud). Means across the three grouped
3-fold holdouts, `reranker-top20`:

| Run                                                    |   R@5 |  R@20 | NDCG@5 | Ctx@4k | Full evals | Router time | Total time |
| ------------------------------------------------------ | ----: | ----: | -----: | -----: | ---------: | ----------: | ---------: |
| A default (`retrieval-2026-08-25T12-38-44.008Z.json`)  | 55.8% | 80.1% |  42.6% |  70.3% |       3373 |    2326.7 s |   2415.2 s |
| B v2 shape (`retrieval-2026-08-25T13-46-00.085Z.json`) | 53.3% | 79.6% |  40.5% |  64.9% |       3395 |    2357.3 s |   2447.1 s |

The v2 shape does not reach default quality within noise: Context@4k drops in every fold
(-9.3/-6.3/-0.7 points), R@5 and NDCG@5 trend below on average while fold spread overlaps. Wall time
is equal (+1.3%): under the shared proxy pre-stage and expansion factor both strategies converge to
nearly identical full-evaluation budgets, so the historical successive-halving speed advantage no
longer exists in this architecture. The stability wiring itself works as intended — the cloud-dense
archive gives the fit-all winner a much richer neighbourhood (20 neighbours, plateau width 2.0 versus
4/1.3 on the default run). This result kept `proxy-promotion` as the default at that point. The funnel
follow-up below supersedes that runtime decision.

### Halving Funnel Follow-Up (#189)

The first-principles funnel removes full-quality evaluation from every coordinate step. It
proxy-scores 512 broad scouts plus corner hypotheses, keeps 32 objective-diverse survivors, samples
16 radius-2 Sobol points around each survivor, then fully evaluates 256 finalists plus static base
seeds exactly once. The selected fd-develop artifact is
`retrieval-2026-08-26T20-03-00.144Z.json`; means again cover the three grouped 3-fold
`reranker-top20` holdouts:

| Run                                                   |   R@5 |  R@20 | NDCG@5 | Ctx@4k | Full evals | Router time | Total time |
| ----------------------------------------------------- | ----: | ----: | -----: | -----: | ---------: | ----------: | ---------: |
| A default (`retrieval-2026-08-25T12-38-44.008Z.json`) | 55.8% | 80.1% |  42.6% |  70.3% |       3373 |    2326.7 s |   2415.2 s |
| C funnel (`retrieval-2026-08-26T20-03-00.144Z.json`)  | 56.2% | 79.7% |  43.3% |  69.2% |        287 |     203.3 s |    296.5 s |

The funnel cuts router time by 91.3% and total time by 87.7%. R@5 (+0.4 points), R@20 (-0.4), and
NDCG@5 (+0.7) are inside the one-point noise budget; Context@4k is 1.11 points lower, narrowly outside
it. The experiments bracketed the last-stage budget at 24, 64, 256, and 384 finalists. Quality
improved through 256; 384 produced identical metrics with 65 s more router time. Doubling the cloud
to 32 points per survivor and widening radius from 2 to 3 also added proxy work without improving
quality. The 512/32/16-r2/256 schedule is therefore the measured Pareto point. Runtime is the deciding
constraint for repository growth, so `halving-funnel` is the benchmark default despite the 1.11-point
Context@4k delta. Use `PIX_BENCH_ROUTER_STRATEGY=proxy-promotion` for the slower control.

## Schema 27: Selectable Global Scout Sequence

Schema 27 exposes the global scout sequence through `PIX_BENCH_SCOUT_SEQUENCE=halton|sobol|random` and
records the selection as `scoutSequence` plus the `algorithm` prefix of every artifact. Sobol is a
deterministic Gray-code construction whose direction numbers derive from primitive polynomials over
GF(2) (odd initialization, no optimality claim). Halton, Sobol, and random share the same scout count,
coordinate levels, base seeds, development-only selection, and holdout protocol; the deterministic
random-scout baseline still runs alongside every structured search. The Halton-vs-Sobol-vs-random
comparison landed in the Schema 29 section below: all differences fall inside measurement noise.

## Schema 26: Binary NDCG Direct-Objective Smoke

The `fd` MiniLM smoke artifact `retrieval-2026-08-06T18-27-13.604Z.json` compares the new NDCG@5-first
`direct` objective with the historical `direct-recall-first` priority under the same grouped folds,
seeds, DBSF fusion, and hard Recall@20/50 plus Context@4k guardrails. The artifact is local and ignored.

| Objective      | NDCG@5 | NDCG@10 | NDCG@20 | NDCG@50 |   R@5 |  R@20 | Context@4k |
| -------------- | -----: | ------: | ------: | ------: | ----: | ----: | ---------: |
| NDCG@5-first   |  57.0% |   61.5% |   62.5% |   64.2% | 73.3% | 91.3% |      87.3% |
| Recall@5-first |  59.8% |   63.2% |   64.2% |   65.8% | 76.7% | 91.3% |      87.3% |

This single-repository smoke run validates the complete measurement and ablation path, but does not
support promoting the NDCG-first candidate: Recall-first is stronger on every reported holdout NDCG
cutoff and R@5 while tying the coverage guardrails. A full multi-repository run is still required for
any Production decision; issue #172 itself remains benchmark-only.
The matched Successive-Halving smoke artifact `retrieval-2026-08-06T18-27-50.835Z.json` also completed
with objective-specific archive selection, validating that the ablation is executed rather than emitted
as repeated labels in both supported search strategies.

## Schema 24: Selectable Router Search

Schema 24 exposes the current `proxy-promotion` search and the historical `successive-halving`
algorithm from commits `1754725` and `2f92428` through `PIX_BENCH_ROUTER_STRATEGY`. The legacy path
uses the original `halvingKeepFactor: 8`, lexicographic `R@20/R@10/Context@4k/MRR` comparator, and
does not run the later random-scout baseline. Both runs below used the same MiniLM model, pinned corpus,
warm retrieval cache, DBSF fusion, and 11 native worker threads.

### FastAPI Develop Sanity Check

| Strategy             | Artifact                                  | Router time | Total time | Dynamic holdout summary (R@5/R@10/R@20/R@50/Context@4k)      |
| -------------------- | ----------------------------------------- | ----------: | ---------: | ------------------------------------------------------------ |
| `successive-halving` | `retrieval-2026-08-05T01-57-19.822Z.json` |     18.56 s |    23.59 s | 51.3%/64.3%/77.3%/88.7%/58.7%                                |
| `proxy-promotion`    | `retrieval-2026-08-05T01-59-43.049Z.json` |    114.59 s |   119.64 s | objective-specific; 54.0%/65.0%/72.3%/85.0%/58.7% for direct |

Successive Halving was 83.8% faster on this warm-cache control. Its objective-specific output is one
historical candidate repeated across the current three-objective artifact rows; Proxy Promotion selects
objective-specific candidates. This is a sanity check of behavior and queue integration, not a quality
promotion decision.

### Effect v4 Develop Sanity Check

| Strategy             | Artifact                                  | Router time | Total time | Dynamic holdout summary (R@5/R@10/R@20/R@50/Context@4k)      |
| -------------------- | ----------------------------------------- | ----------: | ---------: | ------------------------------------------------------------ |
| `successive-halving` | `retrieval-2026-08-05T02-00-45.058Z.json` |     29.62 s |    46.62 s | 40.0%/52.0%/59.3%/82.0%/48.0%                                |
| `proxy-promotion`    | `retrieval-2026-08-05T01-52-54.327Z.json` |    938.61 s |   954.79 s | objective-specific; 32.7%/42.0%/52.0%/80.0%/42.0% for direct |

Successive Halving was 96.8% faster on the larger Effect v4 control. The worker queue completed both
strategies successfully; the large runtime gap comes from candidate selection/evaluation volume, not
embedding, which was reused from the persistent cache.

## Schema 20: Search-Priority DBSF Selection

The historical schema-20 `search-priority` full-profile `fd` run is
`benchmarks/results/retrieval-2026-08-03T23-34-02.311Z.json`. Its authored query-form objective is
`identifier/agentTask/naturalQuestion/searchPhrase = 1/2/3/4`; the profile's channel weights are
authored seeds, not benchmark-derived deployment weights. This evidence predates the current schema-23
artifact format. Result artifacts are ignored and the referenced JSON is available only in the local
worktree that produced that promotion evidence.

DBSF is the provisional production fusion choice from this evidence. Its fit-all result was
`R@5/R@10/R@20/Context@4k = 80.7%/96.7%/100.0%/81.3%`, compared with Relative Score at
`68.7%/96.7%/100.0%/73.3%`. Grouped holdouts also favored DBSF at R@5 and Context@4k
(`84.0%/81.3%` versus `69.3%/73.3%`), while R@10 and R@20 remained close. This is a single-repository
promotion signal, not a product-wide generalization claim; issue #166 owns the broader validation work.

The promoted Production configuration is the dynamic DBSF router, not the static fit-all weights:

| Parameter family | Identity | CamelCase |  BM25 | Dense | Sparse |
| ---------------- | -------: | --------: | ----: | ----: | -----: |
| Base weight      |     0.60 |      0.50 |  0.90 |  1.00 |   0.10 |
| Score            |     0.00 |      0.50 |  0.80 |  0.60 |   0.00 |
| Geometry         |     0.00 |      0.60 |  0.10 |  0.00 |   0.00 |
| Term coverage    |     0.00 |      0.10 |  0.20 |  0.00 |   0.00 |
| Pairwise         |     0.00 |      0.90 |  0.80 |  0.80 |   0.70 |
| Dense confidence |     0.00 |      0.00 |  0.00 |  0.60 |   0.00 |
| Identifier       |     0.00 |      0.40 | -0.10 | -0.10 |  -0.70 |
| Query length     |     0.00 |     -0.30 | -0.40 | -0.30 |  -0.40 |

Production used this configuration until [ADR 0032](../docs/adr/0032-one-set-of-router-weights.md) replaced it.
Benchmark-owned optimization profiles retain their authored base priors and are not separately promoted.

## Schema 17: Experimental Sparse Smoke

Schema 17 adds the benchmark-only Distill sparse ONNX channel while leaving production's earlier four-channel
RRF router unchanged. The first smoke artifact is
`benchmarks/results/retrieval-2026-08-01T01-16-16.441Z.json`; the warm-cache rerun is
`benchmarks/results/retrieval-2026-08-01T01-23-05.432Z.json`.

The cold `fd` smoke run loaded the 67M document model in `16.19 s` and spent `7.44 s` encoding/cache
writing. The warm rerun reported `cacheHit=yes`, `0.56 s` model load, and `0.00 s` chunk/cache work.
Sparse-only `R@20` was `66.7%` for agent tasks, `80.0%` for identifiers, `60.0%` for natural questions,
and `66.7%` for search phrases. Sparse-inclusive RRF matched the existing four-channel historical RRF at aggregate
`R@20` on this smoke corpus; this is an implementation check, not holdout evidence for production.

The warm full-corpus validate artifact is
`benchmarks/results/retrieval-2026-08-01T01-58-14.247Z.json`. All three sparse caches hit. The static
DBSF candidate with sparse included reached grouped `R@5/R@10/R@20/Context@4k = 60.6%/71.7%/79.4%/63.6%`
and LORO `61.4%/73.1%/81.7%/67.5%`; the fit-all candidate selected `0.40/0.00/1.00/0.70/0.00`
in Identity/CamelCase/BM25/Dense/Sparse order. The historical four-channel RRF holdouts remained the
Schema-16 values exactly (`55.0%/63.6%/70.3%/84.7%/58.6%` for both grouped and LORO). Sparse is
therefore wired and measurable, but the current validate run does not justify production promotion.

The matched MiniLM three-fusion artifact is `benchmarks/results/retrieval-2026-08-01T10-12-09.945Z.json`.
Static holdouts were:

| Fusion         | Grouped R@5 | Grouped R@10 | Grouped R@20 | Grouped Context@4k | LORO R@5 | LORO R@10 | LORO R@20 | LORO Context@4k |
| -------------- | ----------: | -----------: | -----------: | -----------------: | -------: | --------: | --------: | --------------: |
| RRF            |       62.8% |        72.2% |        75.8% |              66.1% |    60.8% |     70.8% |     78.6% |           65.8% |
| Relative score |       58.3% |        69.7% |        83.1% |              64.4% |    60.8% |     71.1% |     83.3% |           66.1% |
| DBSF           |       60.6% |        71.7% |        79.4% |              63.6% |    61.4% |     73.1% |     81.7% |           67.5% |

Relative score is the strongest MiniLM static R@20 candidate. Its selected dynamic LORO candidates
miss the production guardrail, so the fit-all values below are descriptive rather than deployment
evidence. The fit-all sparse weights are fusion-specific: `0.10` for RRF, `0.25` for Relative Score,
and `0.00` for DBSF.

### Matched BGE Full Run

The same schema-17 full profile was run with `Xenova/bge-small-en-v1.5` in
`benchmarks/results/retrieval-2026-08-01T09-22-46.752Z.json`. Both model runs use the same three pinned
repositories, `180` query representations, grouped 5-fold and leave-one-repository-out holdouts, all
three fusion methods, and both static and evidence-router fit-all candidates.

Sparse integration checks passed for both artifacts: all three repository caches hit, each artifact has
`180` sparse and `180` `rrf+sparse` measurements, and all `180` `rrf` versus `rrf-no-sparse` control
pairs are identical. The raw full-corpus rows are not holdouts, but they show the marginal effect before
fusion tuning:

| Model     | Dense-only R@20 | Sparse-only R@20 | RRF R@20 | RRF+sparse R@20 | Sparse delta | RRF Ctx@4k | RRF+sparse Ctx@4k |
| --------- | --------------: | ---------------: | -------: | --------------: | -----------: | ---------: | ----------------: |
| MiniLM    |           74.4% |            45.6% |    70.3% |           76.4% |       +6.1pp |      59.7% |             62.8% |
| BGE-small |           81.9% |            45.6% |    73.1% |           75.0% |       +1.9pp |      58.6% |             60.6% |

The holdout and static fit-all picture is:

| Model     | Fusion         | Grouped R@20 | LORO R@20 | Fit-all weights I/C/B/D/S | Fit-all R@20 | Fit-all Ctx@4k |
| --------- | -------------- | -----------: | --------: | ------------------------- | -----------: | -------------: |
| MiniLM    | RRF            |        75.8% |     78.6% | 0.25/0.10/1.00/0.70/0.10  |        82.2% |          69.2% |
| MiniLM    | Relative score |        83.1% |     83.3% | 0.30/0.30/1.00/0.50/0.25  |        84.7% |          66.9% |
| MiniLM    | DBSF           |        79.4% |     81.7% | 0.40/0.00/1.00/0.70/0.00  |        83.9% |          64.7% |
| BGE-small | RRF            |        86.4% |     81.1% | 0.10/0.20/0.67/1.00/0.00  |        87.8% |          68.6% |
| BGE-small | Relative score |        86.7% |     88.3% | 0.20/0.25/0.80/1.00/0.00  |        89.4% |          69.4% |
| BGE-small | DBSF           |        87.8% |     88.3% | 0.20/0.20/0.50/1.00/0.00  |        89.4% |          68.9% |

The direct-objective evidence-router fit-all candidates also retain a positive sparse base weight:
MiniLM uses `0.10/0.25/0.20` for RRF/Relative Score/DBSF and BGE uses `0.10/0.10/0.10`.
The static `0.00` in the BGE fit-all rows is therefore not a missing channel. Static candidates are
explicitly allowed to use `0` (`WEIGHT_LEVELS = [0, 0.5, 1, 2]`); BGE's stronger dense channel made
Sparse redundant for that particular all-sample static objective. MiniLM still assigns Sparse positive
fit-all weight for RRF and Relative Score, and raw equal-weight RRF improves by `6.1` R@20 points.
Sparse is consequently a useful complementary benchmark channel, but its weight must remain model- and
fusion-specific rather than being forced globally.

## Schema 16: Production RRF Guardrails And Objective-Specific Router Search

Schema 16 adds an explicit holdout evaluation of the current production RRF query-length router,
Recall@50, and three deployment objectives: `direct`, `reranker-top20`, and `reranker-top50`. One
shared Pareto search produces candidates for all three objectives. Candidate selection uses a 1%
development guardrail against the production RRF baseline; holdout rows below decide generalization.
The artifact is `benchmarks/results/retrieval-2026-07-31T23-54-20.351Z.json`.

### Production RRF Holdouts

| Model  | Validation strategy |   R@5 |  R@10 |  R@20 |  R@50 | Context@4k |
| ------ | ------------------- | ----: | ----: | ----: | ----: | ---------: |
| MiniLM | Grouped 5-fold      | 55.0% | 63.6% | 70.3% | 84.7% |      58.6% |
| MiniLM | LORO                | 55.0% | 63.6% | 70.3% | 84.7% |      58.6% |

### Objective Holdouts

Validation metrics are excluded-fold results. Production columns are repeated here as the guardrail
reference for each objective.

| Objective      | Validation strategy | Production R@5 | Dynamic R@5 | Production R@10 | Dynamic R@10 | Production R@20 | Dynamic R@20 | Production R@50 | Dynamic R@50 | Production Context@4k | Dynamic Context@4k |
| -------------- | ------------------- | -------------: | ----------: | --------------: | -----------: | --------------: | -----------: | --------------: | -----------: | --------------------: | -----------------: |
| direct         | Grouped 5-fold      |          55.0% |       61.7% |           63.6% |        71.9% |           70.3% |        80.0% |           84.7% |        86.4% |                 58.6% |              67.5% |
| reranker-top20 | Grouped 5-fold      |          55.0% |       63.3% |           63.6% |        74.2% |           70.3% |        78.1% |           84.7% |        88.9% |                 58.6% |              66.1% |
| reranker-top50 | Grouped 5-fold      |          55.0% |       59.4% |           63.6% |        72.5% |           70.3% |        80.3% |           84.7% |        89.2% |                 58.6% |              63.9% |
| direct         | LORO                |          55.0% |       61.1% |           63.6% |        73.6% |           70.3% |        81.9% |           84.7% |        88.9% |                 58.6% |              66.4% |
| reranker-top20 | LORO                |          55.0% |       60.0% |           63.6% |        72.5% |           70.3% |        81.1% |           84.7% |        89.4% |                 58.6% |              65.3% |
| reranker-top50 | LORO                |          55.0% |       59.2% |           63.6% |        71.4% |           70.3% |        80.6% |           84.7% |        88.3% |                 58.6% |              62.5% |

The direct objective is strongest at R@5, while `reranker-top50` is strongest at R@50. The
reranker-top20 candidate is competitive at R@20 and preserves a larger context-recall margin than
the top-50 candidate. These results support separate scenario candidates, not one universal router;
they do not yet justify changing production routing or adding a reranker.

### Fit-All Candidates

The final candidates are descriptive fits over all 180 samples. The dynamic base weights are shown;
the artifact retains all learned feature influences.

| Objective      | Base weights I/C/B/D | Fit R@5 | Fit R@10 | Fit R@20 | Fit R@50 | Fit Context@4k |
| -------------- | -------------------- | ------: | -------: | -------: | -------: | -------------: |
| direct         | 1.00/0.11/0.30/0.60  |   66.7% |    75.3% |    81.4% |    86.7% |          71.9% |
| reranker-top20 | 0.40/0.80/1.00/1.00  |   60.0% |    73.1% |    84.2% |    91.4% |          64.4% |
| reranker-top50 | 0.60/0.80/1.00/1.00  |   59.7% |    72.5% |    83.1% |    92.5% |          61.7% |

### Compute Timing

Compute timing excludes JSON and Markdown artifact serialization. The run took `471.30 s` total:
router search `419.99 s`, fusion search `32.52 s`, corpus preparation `9.60 s`, embedding `2.06 s`,
and SQLite retrieval `2.58 s`. The fit-all search evaluated `3,973` proxy candidates and `2,580`
full candidates per shared search. The additional objectives increase search cost; future reductions
must preserve the shared-search and holdout semantics.

## Schema 15: Successive Halving Router Search

Schema 15 adds deterministic successive halving to the evidence-router optimizer. Each candidate pool is
first evaluated on a 25% proxy sample, stratified by repository and query form with a 32-sample minimum;
the best eight beam widths and protected exact elites receive full development evaluation. The artifact
is `benchmarks/results/retrieval-2026-07-31T17-38-02.556Z.json`.

The validate run uses the same MiniLM model, pinned repositories, folds, and static DBSF controls as
Schema 14. Hold-out quality remains within rounding-level movement while compute time improves from
`390.61 s` to `361.76 s` (`-7.4%`); router search improves from `343.33 s` to `311.26 s` (`-9.3%`).

### Dynamic Hold-outs

| Model  | Fusion | Validation strategy |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ------------------- | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | Grouped 5-fold      | 62.2% | 73.6% | 78.1% |      65.6% |
| MiniLM | DBSF   | LORO                | 63.3% | 73.1% | 80.0% |      69.2% |

### Static Controls

| Model  | Fusion | Validation strategy |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ------------------- | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | Grouped 5-fold      | 61.7% | 72.5% | 79.4% |      63.1% |
| MiniLM | DBSF   | LORO                | 59.2% | 73.1% | 81.1% |      64.2% |

### Fit-All Preview

| Model  | Fusion |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | 59.4% | 74.2% | 83.9% |      65.3% |

### Compute Timing

Compute timing excludes JSON and Markdown artifact serialization. The run took `361.76 s` total:
router search `311.26 s`, fusion search `32.30 s`, corpus preparation `9.20 s`, embedding `2.02 s`,
and SQLite retrieval `2.50 s`. The fit-all router evaluated `3,693` proxy candidates and `2,384` full
candidates. The small hold-out movements are recorded rather than treated as a universal quality gain;
future optimizer changes must compare the same pinned corpora, model, folds, and static controls.

### Strategy Equivalence Check

There is a matched Schema-19 `fd` smoke comparison between
`retrieval-2026-08-02T01-31-54.105Z.json` (`successive-halving-pareto`) and
`retrieval-2026-08-03T15-09-38.902Z.json` (`proxy-promotion`). Both use the same pinned corpus, model,
folds, DBSF router, objectives, and guardrail settings. The weighted evidence-router holdout summaries
are identical at the reported precision for all three objectives. Successive Halving took `97.01 s`
of router time; proxy promotion took `111.90 s`.

This supports using Successive Halving as a faster benchmark-search mode with no observed quality loss
on this control. It is an artifact comparison, not an automated strategy A/B test, and it does not yet
establish equivalence on the larger FastAPI and Effect-TS corpora. The older Schema-14/15 comparison
also found only rounding-level holdout movement while successive halving reduced router time by `9.3%`.

## Schema 14: Router Search Strategy And Runtime Telemetry

Schema 14 records the deterministic `halton-global-scout-elitist-beam` router search strategy and
compute-time breakdown in every artifact. The strategy uses 64 global Halton scout points, a six-
candidate elitist beam, two alternating coordinate passes, and a 200-candidate fusion depth. Fusion
normalization is cached per ranking and method so candidate weights do not repeat invariant work. The
artifact is `benchmarks/results/retrieval-2026-07-31T16-03-14.892Z.json`.

The validate run uses MiniLM on all three pinned repositories. Dynamic quality is compared with a
static DBSF baseline selected on the same development samples; all reported validation rows are
excluded-fold results.

### Dynamic Hold-outs

| Model  | Fusion | Validation strategy |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ------------------- | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | Grouped 5-fold      | 62.2% | 73.6% | 78.1% |      65.6% |
| MiniLM | DBSF   | LORO                | 63.3% | 73.1% | 80.0% |      69.2% |

### Static Controls

| Model  | Fusion | Validation strategy |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ------------------- | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | Grouped 5-fold      | 61.7% | 72.5% | 79.4% |      63.1% |
| MiniLM | DBSF   | LORO                | 59.2% | 73.1% | 81.1% |      64.2% |

### Fit-All Preview

| Model  | Fusion |   R@5 |  R@10 |  R@20 | Context@4k |
| ------ | ------ | ----: | ----: | ----: | ---------: |
| MiniLM | DBSF   | 60.0% | 74.2% | 83.9% |      64.7% |

### Compute Timing

Compute timing excludes JSON and Markdown artifact serialization. The router optimizer dominates the
run cost: `343.33 s` of `390.61 s` total compute time. Fusion search takes `30.25 s`; corpus
preparation takes `8.61 s`; embedding takes `1.77 s`; SQLite retrieval takes `2.33 s`.

On the identical `smoke` profile, cached fusion normalization reduced compute time from `53.28 s` to
`41.07 s` and router search from `44.39 s` to `35.38 s`; the quality tables remained unchanged.

The new search strategy improves exploration, but this run is the new Schema-14 reference rather than
a claim of universal quality improvement. Future optimizer changes must compare the same pinned
corpora, model, folds, and static controls before promotion.

## Schema 13: Recall@5 And Stratified Grouped Folds

Schema 13 adds aggregate `Recall@5` to quality summaries and reports. Grouped folds now use a fixed-seed
deterministic shuffle of intent groups per repository followed by category/difficulty-stratified assignment;
leave-one-repository-out remains the separate repository-generalization holdout. The BGE full run below uses
the new grouped split and all three active fusion methods. The artifact is
`benchmarks/results/retrieval-2026-07-31T13-29-31.177Z.json`.

### Dynamic Hold-outs

| Model     | Fusion         | Validation strategy |   R@5 |  R@10 |  R@20 | Context@4k |
| --------- | -------------- | ------------------- | ----: | ----: | ----: | ---------: |
| BGE-small | RRF            | Grouped 5-fold      | 65.3% | 76.4% | 86.9% |      70.0% |
| BGE-small | RRF            | LORO                | 62.2% | 75.3% | 84.4% |      70.0% |
| BGE-small | Relative score | Grouped 5-fold      | 62.8% | 76.1% | 88.9% |      67.8% |
| BGE-small | Relative score | LORO                | 62.8% | 75.3% | 87.2% |      67.2% |
| BGE-small | DBSF           | Grouped 5-fold      | 62.2% | 75.3% | 86.7% |      65.3% |
| BGE-small | DBSF           | LORO                | 63.9% | 75.8% | 88.3% |      68.3% |

### Fit-All Preview

| Model     | Fusion         |   R@5 |  R@10 |  R@20 | Context@4k |
| --------- | -------------- | ----: | ----: | ----: | ---------: |
| BGE-small | RRF            | 65.0% | 75.8% | 88.3% |      69.7% |
| BGE-small | Relative score | 64.2% | 77.8% | 89.4% |      71.1% |
| BGE-small | DBSF           | 64.2% | 77.5% | 90.0% |      69.4% |

LORO is unchanged from Schema 12, as expected: only the grouped intent assignment changed. Relative
Score remains the strongest grouped dynamic candidate at R@20 (88.9%), while RRF has the strongest
grouped dynamic `R@5` and context recall. DBSF loses grouped holdout quality relative to the previous
split, so the grouped result is split-sensitive; the LORO result remains the stronger cross-repository
generalization signal.

## Schema 12: Dense Confidence And BGE Comparison

Schema 12 adds dense confidence from the dense score distribution: top score relative to the median,
MAD-based robust deviation, and score-tail strength. The full milestone now evaluates MiniLM and BGE
separately with all three fusion methods. Each model still runs in its own process so model selection,
cache identity, and timing remain unambiguous.

### Dynamic Hold-outs

| Model     | Fusion         | Validation strategy |  R@10 |  R@20 | Context@4k |
| --------- | -------------- | ------------------- | ----: | ----: | ---------: |
| MiniLM    | RRF            | Grouped 5-fold      | 66.9% | 76.4% |      63.3% |
| MiniLM    | RRF            | LORO                | 72.5% | 80.3% |      67.5% |
| MiniLM    | Relative score | Grouped 5-fold      | 73.3% | 82.8% |      65.0% |
| MiniLM    | Relative score | LORO                | 68.1% | 83.6% |      60.6% |
| MiniLM    | DBSF           | Grouped 5-fold      | 72.5% | 80.8% |      66.1% |
| MiniLM    | DBSF           | LORO                | 73.1% | 80.3% |      68.6% |
| BGE-small | RRF            | Grouped 5-fold      | 74.7% | 85.0% |      67.5% |
| BGE-small | RRF            | LORO                | 75.3% | 84.4% |      70.0% |
| BGE-small | Relative score | Grouped 5-fold      | 76.7% | 87.8% |      68.9% |
| BGE-small | Relative score | LORO                | 75.3% | 87.2% |      67.2% |
| BGE-small | DBSF           | Grouped 5-fold      | 76.4% | 88.9% |      68.1% |
| BGE-small | DBSF           | LORO                | 75.8% | 88.3% |      68.3% |

### Fit-All Preview

| Model     | Fusion         |  R@10 |  R@20 | Context@4k |
| --------- | -------------- | ----: | ----: | ---------: |
| MiniLM    | RRF            | 69.2% | 83.6% |      65.6% |
| MiniLM    | Relative score | 72.5% | 85.8% |      63.3% |
| MiniLM    | DBSF           | 74.2% | 83.9% |      66.4% |
| BGE-small | RRF            | 75.8% | 88.3% |      69.7% |
| BGE-small | Relative score | 77.8% | 89.4% |      71.1% |
| BGE-small | DBSF           | 77.5% | 90.0% |      69.4% |

BGE improves dense and fused hold-out recall substantially over MiniLM. For MiniLM, Relative Score
remains the strongest dynamic recall candidate. For BGE, DBSF leads dynamic R@20 in both grouped and
LORO validation. Dense confidence changes the ranking and context trade-offs but is not a universal
improvement; the model and fusion method must remain paired in regression comparisons.

## Schema 11: Pairwise Agreement

Schema 11 replaces aggregate cross-channel agreement with symmetric agreement across all six channel
pairs at K=5, 10, and 20. The active comparison contains Relative Score and DBSF only; RRF remains a
historical reference and is not run in the active matrix.

| Fusion         | Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Relative score | Grouped 5-fold      |       70.8% |        72.2% |       82.8% |        83.3% |             61.9% |              65.6% |
| Relative score | LORO                |       70.8% |        68.3% |       83.3% |        82.8% |             64.7% |              61.1% |
| DBSF           | Grouped 5-fold      |       71.9% |        72.5% |       78.9% |        80.8% |             65.0% |              65.6% |
| DBSF           | LORO                |       72.5% |        72.5% |       81.1% |        79.7% |             64.7% |              68.6% |

### Fit-All Preview

| Fusion         | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Relative score |       73.9% |        72.8% |       84.7% |        85.3% |             63.6% |              64.7% |
| DBSF           |       74.2% |        73.6% |       83.9% |        83.9% |             64.7% |              65.8% |

Pairwise agreement is not a robust improvement over Schema 10. Relative Score gains 1.1 grouped
R@20 points but loses 0.9 LORO R@10 and 0.5 LORO R@20. DBSF has unchanged dynamic recall and only
small context movement. Relative Score remains the recall-first candidate, but pairwise agreement
does not justify a production change by itself.

## Schema 10: Query-Term Coverage Across Fusion Methods

Schema 10 adds three lexical coverage signals to the Schema-9 router: BM25 query coverage weighted
by term IDF, exact full-identifier coverage, and CamelCase constituent coverage. The signals are
mapped to their corresponding channels; dense receives a neutral value. Static and dynamic rows use
the same fusion method.

| Fusion         | Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Weighted RRF   | Grouped 5-fold      |       69.2% |        68.1% |       76.9% |        76.4% |             64.4% |              64.4% |
| Weighted RRF   | LORO                |       70.8% |        71.4% |       78.6% |        80.3% |             66.9% |              67.5% |
| Relative score | Grouped 5-fold      |       70.8% |        72.8% |       82.8% |        82.2% |             61.9% |              66.7% |
| Relative score | LORO                |       70.8% |        69.2% |       83.3% |        83.3% |             64.7% |              61.4% |
| DBSF           | Grouped 5-fold      |       71.9% |        72.5% |       78.9% |        80.8% |             65.0% |              66.1% |
| DBSF           | LORO                |       72.5% |        72.5% |       81.1% |        79.7% |             64.7% |              68.6% |

### Fit-All Preview

These candidates use all 180 query representations and are descriptive in-sample measurements, not
generalization evidence.

| Fusion         | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Weighted RRF   |       68.1% |        67.5% |       83.1% |        83.6% |             62.8% |              63.3% |
| Relative score |       73.9% |        74.7% |       84.7% |        85.3% |             63.6% |              64.2% |
| DBSF           |       74.2% |        75.3% |       83.9% |        83.9% |             64.7% |              64.2% |

Among dynamic holdouts, relative-score remains best for R@20 in both grouped and LORO validation.
DBSF has the strongest LORO R@10 and context recall; relative-score has the strongest grouped R@10
and context recall. Term coverage therefore adds useful context quality in several splits but does
not displace relative-score as the recall-first candidate.

## Schema 9: Score Geometry Across Fusion Methods

Schema 9 adds one composite score-geometry confidence signal to the stable schema-5 linear router.
It combines normalized top-score gaps, score-curve area, plateau width, entropy, and effective
candidate count. The router is evaluated independently with RRF, relative-score fusion, and DBSF;
each static baseline uses the same fusion method as its dynamic counterpart.

| Fusion         | Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Weighted RRF   | Grouped 5-fold      |       69.2% |        66.9% |       76.9% |        75.8% |             64.4% |              62.8% |
| Weighted RRF   | LORO                |       70.8% |        71.4% |       78.6% |        80.3% |             66.9% |              68.1% |
| Relative score | Grouped 5-fold      |       70.8% |        72.8% |       82.8% |        82.2% |             61.9% |              66.1% |
| Relative score | LORO                |       70.8% |        70.8% |       83.3% |        82.8% |             64.7% |              64.2% |
| DBSF           | Grouped 5-fold      |       71.9% |        72.5% |       78.9% |        80.8% |             65.0% |              65.0% |
| DBSF           | LORO                |       72.5% |        73.1% |       81.1% |        80.8% |             64.7% |              65.8% |

### Fit-All Preview

These candidates are fitted and measured on all 180 query representations. They are useful for
comparing the eventual deployment candidates, but they are in-sample and do not replace hold-out
quality.

| Fusion         | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| -------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Weighted RRF   |       68.1% |        67.5% |       83.1% |        83.6% |             62.8% |              63.3% |
| Relative score |       73.9% |        74.4% |       84.7% |        85.3% |             63.6% |              64.2% |
| DBSF           |       74.2% |        73.6% |       83.9% |        83.9% |             64.7% |              66.4% |

Relative-score is also the strongest fit-all dynamic candidate for R@10 and R@20. DBSF has the
strongest fit-all dynamic context recall. The hold-out rows above remain the decision criterion.

The static columns are controls for measuring the incremental value of score geometry; the dynamic
columns determine which fusion path is strongest. Among dynamic routers, relative-score leads grouped
R@10, grouped R@20, grouped context recall, and LORO R@20. DBSF leads LORO R@10, while RRF leads only
LORO context recall. With recall as the primary objective, relative-score is therefore the current
best dynamic candidate. This does not prove that score geometry itself is universally useful: relative
score's improvement over its static baseline is mixed, so more intents and repositories are needed
before production promotion.

## Schema 8: Dynamic DBSF Weights

Schema 8 changes only the fusion operation used by the stable schema-5 evidence router. Static and
dynamic weights are now both selected and evaluated with DBSF. Query length, identifier shape, score
separation, channel availability, aggregate cross-channel agreement, the linear multiplicative
kernel, and the positive dynamic base floor remain unchanged.

| Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Grouped 3-fold      |       73.1% |        73.1% |       80.0% |        80.3% |             64.4% |              63.9% |
| Grouped 5-fold      |       71.9% |        72.5% |       78.9% |        80.8% |             65.0% |              65.0% |
| Leave-one-repo-out  |       72.5% |        73.1% |       81.1% |        80.3% |             64.7% |              64.2% |
| Fit all 180 queries |       74.2% |        73.6% |       83.9% |        83.9% |             64.7% |              64.7% |

Dynamic DBSF improves grouped 5-fold R@10 by 0.6 points and R@20 by 1.9 points without changing 4k
context recall. Repository generalization is mixed: R@10 improves by 0.6 points, while R@20 loses 0.8
and context recall loses 0.5 points. Fold-selected coefficients remain variable, and the fit-all
candidate does not improve static quality. Schema 8 therefore validates DBSF as a viable dynamic
fusion path but does not justify production promotion. Schema 9 should test score-geometry confidence
signals against this DBSF baseline.

## Schema 7: Static Fusion Methods

Schema 7 restores the stable schema-5 evidence kernel and compares three fusion algorithms using the
same physical rankings. Each method tunes its own positive static channel weights on development
samples before unchanged grouped and repository holdout evaluation. Relative-score fusion applies
per-channel min-max normalization; DBSF normalizes from each top-200 list's mean and sample standard
deviation. Constant or single-result lists contribute a neutral 0.5 in both score-based methods.

| Fusion         | Grouped R@10 | Grouped R@20 | Grouped context@4k | LORO R@10 | LORO R@20 | LORO context@4k |
| -------------- | -----------: | -----------: | -----------------: | --------: | --------: | --------------: |
| Weighted RRF   |        69.2% |        76.9% |              64.4% |     70.8% |     78.6% |           66.9% |
| Relative score |        70.8% |        82.8% |              61.9% |     70.8% |     83.3% |           64.7% |
| DBSF           |        71.9% |        78.9% |              65.0% |     72.5% |     81.1% |           64.7% |

Relative-score fusion provides the largest candidate-recall gain over RRF: +5.9 grouped and +4.7
LORO R@20, at the cost of roughly two context-recall points. DBSF is the more balanced improvement:
it gains 2.7/1.7 R@10 and 2.0/2.5 R@20, improves grouped context by 0.6, and loses 2.2 LORO context
points. Score magnitude therefore contains substantial useful information that rank-only RRF drops.
Schema 8 should evaluate evidence-based dynamic weights with the strongest score fusion methods rather
than adding new observable signals immediately.

## Schema 6: Symmetric Log2 Evidence Kernel

Schema 6 kept schema 5's positive dynamic bases and replaced the asymmetric linear factors with
signed, per-channel Log2 coefficients. Score separation, agreement, identifier shape, and query
length were centered to [-1, 1]. Their contributions added in Log2 space and were clamped to [-2, 2],
allowing a final evidence multiplier from 0.25 to 4.0. No new observable signal was added.

| Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Grouped 5-fold      |       69.2% |        68.6% |       76.9% |        76.4% |             64.4% |              64.4% |
| Leave-one-repo-out  |       70.8% |        69.7% |       78.6% |        81.1% |             66.9% |              65.3% |
| Fit all 180 queries |       68.1% |        69.2% |       83.1% |        83.1% |             62.8% |              62.8% |

The fit-all bases were `1.00/0.50/1.00/0.70`. Score coefficients were
`0.30/-0.10/0.00/-0.10`, agreement coefficients `1.00/0.00/0.00/0.00`, and every identifier and
length coefficient was zero. Fold-selected coefficients varied substantially and often reversed
signs. Compared with schema 5, the Log2 kernel gained 0.8 points of LORO R@20 but lost 1.7 grouped
points; both strategies lost R@10 relative to static baselines. Schema 7 therefore returned to the
schema-5 kernel while preserving schema 6 as a negative experiment.

## Schema 5: Positive Dynamic Bases

Schema 5 changes only the dynamic-router base-weight search: every physical channel receives at least
0.1, while static baselines and evidence coefficients may still use zero. The linear multiplicative
kernel and all observable signals remain identical to schema 4. The search also caches repeated
quality evaluations; this changes runtime, not candidate selection.

| Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Grouped 5-fold      |       69.2% |        68.1% |       76.9% |        78.1% |             64.4% |              63.3% |
| Leave-one-repo-out  |       70.8% |        70.3% |       78.6% |        80.3% |             66.9% |              64.7% |
| Fit all 180 queries |       68.1% |        68.6% |       83.1% |        83.1% |             62.8% |              63.3% |

The fit-all router remains exactly the schema-4 candidate because its bases were already all positive:
`0.40/0.50/1.00/0.70`. Holdout R@20 is effectively unchanged, while LORO context recall drops by
roughly 0.6 points. Forcing a positive base therefore neither solves nor materially worsens routing,
but it confirms that zero-base channel deletion was not driving schema 4's behavior. Schema 6 can now
isolate the symmetric Log2 kernel without dead channels confounding the result.

## Schema 4: Fine-Grained Channel Interactions

Schema 4 replaces shared evidence strengths with per-channel coefficients, adds centered signed
query-length and identifier-shape interactions, and refines parameters in 0.1 steps through a bounded
six-candidate beam with two coordinate passes. It uses the same 180 MiniLM queries and the same
grouped holdouts as schema 3.

| Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Grouped 5-fold      |       69.1% |        68.0% |       76.9% |        78.0% |             64.5% |              63.4% |
| Leave-one-repo-out  |       70.8% |        70.3% |       78.6% |        80.3% |             67.0% |              65.3% |
| Fit all 180 queries |       68.1% |        68.6% |       83.1% |        83.1% |             62.8% |              63.3% |

The fit-all dynamic candidate has base weights `0.40/0.50/1.00/0.70`. Its score coefficients are
`0.20/0.10/0.00/0.00`, agreement coefficients `0.20/0.00/0.00/0.00`, identifier slopes
`0.00/0.00/0.00/-0.10`, and length slopes `0.10/0.00/0.00/0.00`, always in Identity, CamelCase,
BM25, Dense order. These small and partly counterintuitive interactions are not stable across folds.
The finer search improves dynamic holdout R@20 but slightly regresses R@10 and context recall while
also finding a stronger static baseline. This is evidence that the added flexibility is real and that
the holdouts detect its overfitting; it is not yet a production configuration.

### MiniLM versus BGE-small

The same schema-4 run with `Xenova/bge-small-en-v1.5` shows that dense-model quality still matters.
Dense-only R@20 is the unvalidated full-corpus average; router columns are excluded-fold results.

| Model     | Dense-only R@20 | Grouped static R@20 | Grouped dynamic R@20 | LORO static R@20 | LORO dynamic R@20 | Grouped dynamic context@4k | LORO dynamic context@4k |
| --------- | --------------: | ------------------: | -------------------: | ---------------: | ----------------: | -------------------------: | ----------------------: |
| MiniLM    |           74.4% |               76.9% |                78.0% |            78.6% |             80.3% |                      63.4% |                   65.3% |
| BGE-small |           81.9% |               85.0% |                85.6% |            82.2% |             82.8% |                      67.5% |                   67.8% |

BGE-small's stronger dense channel improves every aggregate R@20 and context result. Dynamic evidence
adds 0.6 points of R@20 over BGE's stronger static baseline in both validation strategies, compared
with MiniLM's 1.1 grouped and 1.7 LORO gains. Fusion therefore does not erase the dense-model gap, but
it reduces the repository-generalization gap from 7.6 grouped points to 2.5 LORO points. Model choice
and routing configuration must remain paired: BGE's fit-all router gives Dense a base weight of 1.0,
whereas MiniLM's gives it 0.7. Historical local measurements found BGE roughly twice as slow to embed
the Effect corpus, so its quality gain must still be evaluated against indexing cost.

## Schema 3: Evidence Router MiniLM

Measured across all 180 query representations without exposing authored query-form labels to the
router. Each development split selected one shared router from query length, identifier-like shape,
within-channel score separation, channel availability, and cross-channel rank agreement. The static
comparison selected one fixed weight vector on the same development samples.

| Validation strategy | Static R@10 | Dynamic R@10 | Static R@20 | Dynamic R@20 | Static context@4k | Dynamic context@4k |
| ------------------- | ----------: | -----------: | ----------: | -----------: | ----------------: | -----------------: |
| Grouped 5-fold      |       71.4% |        70.8% |       75.8% |        77.5% |             67.2% |              66.1% |
| Leave-one-repo-out  |       69.2% |        70.8% |       78.1% |        78.6% |             61.4% |              67.5% |
| Fit all 180 queries |       72.5% |        73.1% |       81.1% |        82.5% |             62.5% |              64.4% |

The fit-all candidate uses base weights `0.25/0.25/1.00/0.50` for Identity, CamelCase, BM25, and
Dense, full score-separation influence, no agreement or identifier-shape influence, and half query-
length influence. It is not a production recommendation yet. Fold-selected configurations vary,
grouped R@10 and 4k context recall regress slightly, and the fd repository holdout loses 1.7 points
of R@20 even while gaining 15 points of context recall. The result validates the evidence-routing
mechanism and identifies score separation as promising, but not yet stable enough to replace the
production heuristic.

## Schema 2: Cross-Validated MiniLM

Measured across all 45 intents and all three repositories with four grouped query representations.
The close agreement between grouped 5-fold and leave-one-repository-out is encouraging, but these
weights are still benchmark evidence rather than production routing rules.

| Query form       | Grouped 5-fold R@20 | Leave-one-repo-out R@20 | Fit-all weights I/C/B/D |
| ---------------- | ------------------: | ----------------------: | ----------------------- |
| Identifier       |               85.6% |                   85.5% | `1.00/0.00/0.00/1.00`   |
| Search phrase    |               81.1% |                   83.3% | `0.00/0.25/1.00/0.25`   |
| Natural question |               73.4% |                   74.4% | `0.00/0.25/1.00/0.25`   |
| Agent task       |               75.6% |                   75.6% | `0.00/0.25/1.00/1.00`   |

The exact report is generated locally under `benchmarks/results` with schema version 2. Identifier
queries still need Dense on Effect because the current identifier extractor misses several complex
typed `export const` declarations. That is a retrieval-channel limitation, not evidence that exact
identifier routing inherently requires embeddings.

## Schema 1: Historical

> Historical schema-1 baseline. It predates four query representations, grouped cross-validation,
> automatic GPU selection, and exhaustive subset/weight evaluation. Do not compare these percentages
> directly with schema-2 artifacts.

Measured on 2026-07-30 with the pinned 45-question corpus. This is an exploratory baseline, not a
claim of statistical significance. Eight of nine repository/model cells completed; Jina on the
6,386-chunk Effect corpus exceeded one hour on CPU and remains intentionally unreported.

`Best simple variant` is the highest `R@20` among individual channels, `BM25+dense`, and RRF
leave-one-channel-out ablations. It does not include a reranker.

| Repository | Model     | Dense R@20 | BM25 R@20 | Full RRF R@20 | Best simple variant                | Best R@20 | RRF context recall at 4k |
| ---------- | --------- | ---------: | --------: | ------------: | ---------------------------------- | --------: | -----------------------: |
| Effect v4  | MiniLM    |      40.0% |     66.7% |         53.3% | BM25                               |     66.7% |                    46.7% |
| Effect v4  | BGE-small |      73.3% |     66.7% |         60.0% | RRF without CamelCase              |     73.3% |                    40.0% |
| FastAPI    | MiniLM    |      73.3% |     70.0% |         70.0% | RRF without CamelCase              |     80.0% |                    60.0% |
| FastAPI    | BGE-small |      80.0% |     70.0% |         70.0% | RRF without CamelCase              |     80.0% |                    60.0% |
| FastAPI    | Jina Code |      76.7% |     70.0% |         63.3% | RRF without CamelCase              |     83.3% |                    53.3% |
| fd         | MiniLM    |     100.0% |     73.3% |         93.3% | BM25+dense / RRF without CamelCase |    100.0% |                    73.3% |
| fd         | BGE-small |     100.0% |     73.3% |        100.0% | Dense / full RRF                   |    100.0% |                    73.3% |
| fd         | Jina Code |      93.3% |     73.3% |         86.7% | BM25+dense / RRF without CamelCase |    100.0% |                    73.3% |

## Findings

1. The historical four-channel RRF was not consistently the strongest configuration. CamelCase hurt
   `R@20` on every measured FastAPI model and on both Effect models. Its constituent-word matches
   are too broad for natural-language questions at the current weight.
2. This does not provide evidence for adding a reranker yet. Removing or routing a noisy channel
   improves candidate quality before any expensive model is introduced. Candidate recall should be
   fixed before testing reranking.
3. The code-specific Jina embedder is not consistently better. It trails MiniLM or BGE on dense
   retrieval for both completed Jina corpora while costing much more to index.
4. BGE-small is the strongest dense model on the large Effect corpus and ties the best FastAPI
   `R@20`. MiniLM remains competitive, especially on the small Rust corpus.
5. A 4k estimated-token budget loses relevant chunks even when `R@20` is high. Chunk size and result
   compaction are separate optimization targets from ranking quality.

## Measured Cost

On this machine, embedding the 6,386 Effect chunks took about 5 minutes with MiniLM and 9.7 minutes
with BGE-small. FastAPI's 411 chunks took about 37 seconds with MiniLM, 82 seconds with BGE-small,
and 6.4 minutes with Jina. The interrupted Effect/Jina run exceeded one hour. These are local CPU
measurements, not portable performance guarantees.

## Next Experiment

Keep issue #101 and sparse retrieval deferred. First make the evidence-router rule family more stable
across folds, especially its score-separation calibration and context-budget trade-off, then rerun this
unchanged corpus. Only promote routing rules or test a reranker when grouped and repository holdouts
agree.

## Schema 29: Scout Sequences, Corner Hypotheses, And Search Depth

Schema 27-29 expose three benchmark knobs and record them per artifact:
`PIX_BENCH_SCOUT_SEQUENCE=halton|sobol|random`, `PIX_BENCH_SEED_HYPOTHESES`,
`PIX_BENCH_BEAM_SCHEDULE=decaying`, and `PIX_BENCH_COORDINATE_PASSES`. All runs below used MiniLM,
the search-priority profile, DBSF fusion, proxy promotion, and identical folds and seeds.

Scout sequence comparison on the full develop corpus (fd, fastapi, effect-v4) landed inside
measurement noise everywhere:

| Scouts |   R@5 |  R@20 | NDCG@5 | Ctx@4k |
| ------ | ----: | ----: | -----: | -----: |
| halton | 54.7% | 78.8% |  40.6% |  68.9% |
| sobol  | 53.8% | 78.2% |  40.7% |  68.6% |
| random | 53.8% | 79.6% |  41.3% |  66.8% |

Search-shape comparison answers the wide-versus-deep question: one coordinate pass over widened
starting points (corner hypotheses plus decaying beam) matches two narrow passes at 45% fewer
candidate evaluations.

| Search shape                               |   R@5 | NDCG@5 | Ctx@4k | Full evals |
| ------------------------------------------ | ----: | -----: | -----: | ---------: |
| deep: 2 passes, no hypotheses              | 54.7% |  40.6% |  68.9% |       3365 |
| wide-shallow: 1 pass, hypotheses, decaying | 54.8% |  40.5% |  69.8% |       1839 |

Takeaway: scout quality is not the lever; starting breadth is. The production router can likely drop
to one coordinate pass at equal retrieval quality (tracked in #173).

## Validate-Profile Addendum: Wide Start With Hypotheses

The first validate-profile run with the new knobs (halton scouts, corner hypotheses, decaying beam,
default two passes; artifact of 2026-08-25, MiniLM, search-priority, all three repositories, grouped-5-fold
plus leave-one-repository-out holdouts) confirms the develop-profile picture at holdout level:

| Router                      |   R@5 |  R@20 | NDCG@5 | Ctx@4k |
| --------------------------- | ----: | ----: | -----: | -----: |
| Dynamic (wide + hypotheses) | 53.2% | 79.2% |  40.2% |  65.5% |
| Production compatibility    | 49.5% | 80.0% |  36.9% |  66.9% |

The dynamic router beats the production guardrail on R@5 (+3.7pp) and NDCG@5 (+3.3pp); proxy/full
agreement stayed at 100%. Guardrail passes remain strict (5/32 rows), consistent with earlier
validate runs. The one-pass variant on this profile is still unmeasured.

## Correction: Global-Scout Override Was Not Forwarded

The first pure-sampling and hybrid fd-develop runs below Schema 30 recorded `globalScouts: 256` in
their artifacts while the search actually executed the 64-scout default (the runner omitted the
override; fixed after CodeRabbit review). Corrected re-runs with the override active:

| Strategy                                   |   R@5 |  R@20 | NDCG@5 | Ctx@4k | Full evals |
| ------------------------------------------ | ----: | ----: | -----: | -----: | ---------: |
| pure sampling, 256 random scouts, 0 passes | 62.0% | 84.8% |  47.6% |  77.7% |         72 |
| hybrid, 256 random scouts, 1 pass          | 66.0% | 87.3% |  49.2% |  80.2% |       1770 |

The corrected numbers strengthen the earlier reading: the hybrid stays the strongest configuration
(R@5 66.0% vs 63.7% deep baseline at ~54% of the evaluations), and scout count remains
noise-level on this corpus.
