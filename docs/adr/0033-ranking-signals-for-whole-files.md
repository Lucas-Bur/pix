# 0033: Ranking signals for whole files

## Status

Accepted. Adds to the weights of ADR-0032.

## Context

All five rankings compare a query with single chunks. The right file came first for about two thirds of the
benchmark questions, although it was among the first five for 95 %. Some evidence belongs to the file and not to any
of its chunks. The names under which other files import it are the clearest example.

## Decision

A file signal ranks files instead of chunks. `routeAndFuse` normalizes the ranking with DBSF, multiplies it by the
weight from `FILE_SIGNAL_WEIGHTS`, and adds it to every chunk of the file. The sum is still divided by all weights
with a ranking, so scores stay at roughly 0 to 1. A file signal adds no chunks that the channels did not find.

### Import names

- BM25 over one document per imported file. It has the names that other files import, split into words. Repeats count.
- The weight is 0.2. Files that nobody imports get nothing.
- All matching files are normalized, not only the best 200 as in the channels. Cutting the list at 200 cost T3 Code
  two of 73 first places, because the repository has over 7,000 imported files.
- The names come from the syntax tree of TypeScript, JavaScript, Python, and Rust. Specifiers can be relative, start
  with `~/` or `@/` for the source directory, or name a package of the workspace.
- The index stores what each file imports in `files.module_json`. Matching imports to files, and the BM25 statistics,
  are computed from all files at each refresh. A new, changed, or deleted file therefore also updates files that did
  not change.
- `mergeProjects` gets the raw score of each file with its results and normalizes them again, like the channel scores.

### Start of the file

- One Dense vector per file for its path, a line break, and the first 1,500 characters of its chunks. Its cosine
  similarity to the query is normalized over the best 200 files. The weight is 0.2 as well.
- Text that is too long for the model is halved until it fits. That only happens with more than one token per
  character or so, for example with encoded data.
- The vectors are in `file_vectors` in `.pix/index.db` and in the shared embedding cache. An unchanged file keeps its
  vector. A renamed one gets a new vector, because the path is part of the text.
- A worktree stores all of its file vectors itself, like its BM25 index. Only the vectors of chunks come from the base.
  That is 1.3 KB per file with F2LLM and 4 KB with Qwen3, and needs no second mapping to the base.
- Files with a single chunk get a vector as well. Reusing the one of the chunk would drop the path from the text,
  and nobody measured what that costs.
- `pix bench` stays as it is. The texts are about as long as chunks and go through the same batches.

## Evidence

The prototype was measured with 419 questions from nine repositories and three Dense models. With a weight of 0.2,
import names raised File R@1 from 64.0 to 67.2 % (95 % interval of the gain 0.5 to 6.1). R@5 went from 75.3 to 75.1.
Both signals together reached 69.1 % (2.4 to 8.0) with R@5 at 75.5 and NDCG@20 at 66.4 instead of 64.8. With the weight
chosen without the scored repository, File R@1 was 68.2 %.

[BASELINE.md](../../benchmarks/BASELINE.md#signals-for-whole-files) has the measurement of this implementation for
five repositories and two models. FastAPI loses R@5 with both, because every chunk of a file gets the bonus. Several
chunks of one file, for example `dependencies/models.py`, then fill the first five places. Results grouped by file, the
default output, do not lose: R@5 over the best chunk of the first five files stays at 73.1 % on FastAPI and rises from
62.3 to 63.2 % over all questions. Only `--no-group` shows the loss.

Giving the bonus to fewer chunks is worse, measured with both signals, all questions, and all three models:

| Chunks of a file that get the bonus     |  R@5 | NDCG@20 |
| --------------------------------------- | ---: | ------: |
| all                                     | 75.5 |    66.4 |
| all, with half as much for each further | 74.5 |    65.3 |
| only the best one                       | 73.5 |    64.7 |

The built CLI was also compared with 1.2.0 on seven whole repositories, with grouped results. File R@1 rose from 52.8 to
60.1 %. The optional reranker replaces the order of the best 20 chunks, so little of that gain is left with it: 42.7 to
43.4 %. The numbers are in [BASELINE.md](../../benchmarks/BASELINE.md#whole-repositories-with-the-built-cli).

Alacritty without its reference tests, 983 chunks in 110 files, F2LLM on an NVIDIA GPU under WSL2. The machine was busy
and pix ran with low priority, so the index times vary by several seconds between two runs:

|                                 |   Before | Import names | Both signals |
| ------------------------------- | -------: | -----------: | -----------: |
| Full index, two runs            | 29, 36 s |     35, 33 s |     42, 30 s |
| Dense vectors to compute        |      981 |          981 |        1,091 |
| Size of the index               |   7.2 MB |       7.2 MB |       7.5 MB |
| Query, median of 30 interleaved |   353 ms |       367 ms |       371 ms |

## Alternatives

PageRank, walks along the imports from the first hits, scores of neighbouring files, the number of importers, the words
of the path, and the mean of the chunk vectors were weaker or did not hold up on other repositories.

## Consequences

- Existing indexes are read again once and keep their vectors.
- Go imports whole packages, and a Kotlin import does not name the file, so both are left out. Java would only add the
  class name that the file already has.
- `require()`, dynamic imports, other path aliases, `import module` in Python, and other crates of a Rust workspace are
  not covered.
- Some imports are matched to the wrong file, because pix only compares paths and reads no compiler settings: `super::`
  inside an inline Rust `mod`, `crate::` in a `tests/` directory, `@/` in an app without `src/`, and packages that
  share a name.
- The router search of the benchmark compares weights without file signals. The variant `production` includes them.
