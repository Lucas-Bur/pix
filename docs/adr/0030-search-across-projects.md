# 0030: Search across projects

## Status

Accepted

## Context

A workspace root often excludes its repositories, configuration, and notes through `.gitignore`. A search from the
root finds none of them. Issue #210 asks for one query across several roots, a filter by file type, and the root
of each result.

## Decision

- `pix query --root PROJECT` is repeatable and accepts directories and registered names. The MCP `query` tool has
  the same `roots` parameter, and `project_list` returns the names.
- A named directory belongs to the project around it, as in ADR-0029. If the Git rules of that project exclude the
  directory, its index does not contain the files. The directory then becomes a project with its own index.
- Each root is searched by its own pix process (`pix project query`). Adapters and native libraries resolve files
  against the process directory, see ADR-0026. The processes share the loaded models.
- Each process returns its best results with the raw score of every channel. The calling process fuses these scores
  again over all results. If every project has a reranker, its score decides the order.
- All roots need the same Dense model. Otherwise the query fails and names two roots that differ.
- `--only-path`, also available as `--include`, limits the refresh as well as the results. Other files stay in the
  index as they were. The next query without the option refreshes them.

## Evidence

The indexes of Alacritty, beets, FastAPI, and fd, with the 240 benchmark queries for these repositories. Each query
searches all four. Recall counts the expected files.

| Order of the merged results                         |  R@1 |  R@5 | R@10 |
| --------------------------------------------------- | ---: | ---: | ---: |
| Fused score of each project                         | 27.1 | 53.3 | 69.2 |
| One result per project in turn                      | 17.1 | 55.4 | 70.0 |
| Dense score only                                    | 50.4 | 75.4 | 80.8 |
| Channel scores of the best five files per project   | 53.8 | 77.5 | 81.3 |
| Channel scores of the best 200 chunks of all four   | 46.7 | 77.5 | 84.6 |
| For comparison: only the repository with the answer | 51.2 | 82.5 | 88.3 |

The fused score is relative to the chunks of its own project, so an unrelated project also has a high best score.

On WSL2 with loaded models and fresh indexes, the four projects took 1.2 to 2.0 s, three small directories 0.7 s,
and one project 0.5 s.

## Consequences

- Searching a new directory creates a `.pix` folder there.
- BM25 scores depend on the term statistics of each project and are only roughly comparable.
- One failing project fails the whole query, so missing results are never silent.
