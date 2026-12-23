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

## Evidence

The prototype was measured with 419 questions from nine repositories and three Dense models. With a weight of 0.2,
import names raised File R@1 from 64.0 to 67.2 % (95 % interval of the gain 0.5 to 6.1). R@5 went from 75.3 to 75.1.

[BASELINE.md](../../benchmarks/BASELINE.md#signals-for-whole-files) has the measurement of this implementation for
five repositories and two models. FastAPI loses R@5 with both.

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
