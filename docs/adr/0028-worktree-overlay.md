# 0028: Base index and overlay for worktrees

## Status

Accepted

## Context

Every worktree stored a complete index, although most of its files are the same as in the main checkout. Issue
#209 asks for a base index and worktrees that store only their changes.

## Decision

- The first index of a linked worktree starts from a base: a copy of the main checkout's index, written with
  `VACUUM INTO` to the `pix` folder of the shared Git directory. Files with the same content are taken over,
  the others are processed as in every refresh.
- The base never changes. A new worktree creates a new one when more than 10 % of the files in the main
  checkout differ from it, or when its schema version or the index contract changed: Dense and Sparse model,
  dimensions, dtype, and chunk size.
- Each worktree has its own hard link to its base. The file system frees a base with its last link, so pix needs
  no registry and no cleanup. If a hard link is not possible, the base is copied.
- `.pix/index.db` of the worktree maps its chunks to the base and stores the rest. BM25 and identifier indexes
  are stored completely, because their statistics depend on all chunks.
- The merge happens in the IndexStore adapter. Dense and Sparse scores of both parts are comparable because
  they share the model contract.
- A bare repository has no main checkout. The first indexed worktree provides the base.
- A worktree without a config uses the one of the main checkout and gets its own copy with the first index.

## Evidence

WSL2 with an NVIDIA GPU, the pix repository with 1757 chunks, models already loaded:

| New worktree                                         | Index time | Own index |
| ---------------------------------------------------- | ---------: | --------: |
| Complete index as before                             |          - |   14.5 MB |
| Same commit                                          |      2.0 s |    1.6 MB |
| Three commits older, 26 files, 118 chunks to compute |      7.7 s |    3.1 MB |

The second worktree was indexed without the shared embedding cache. Four queries with 50 results returned the
same chunks and scores as a separate complete index. A query takes 0.6 s as in the main checkout.

## Alternatives

- **Using the main checkout's index directly** would invalidate all worktrees whenever a file in the main
  checkout changes.
- **Copying the index** is simpler and as fast, but saves no space.

## Consequences

- Worktrees that already have an index keep it. `pix reset` followed by `pix index` moves them to a base.
- `pix reset` in the main checkout also deletes the shared base, so new worktrees do not start from content
  that was removed. Worktrees that already use it keep their link until `pix reset` runs there. In a bare
  repository nothing deletes it. Remove `pix/base-*.db` in the Git directory by hand.
- A worktree keeps its base while it is used. Its own part grows with the distance to that base.
- Quantized search needs all vectors in one table. With `vectorSearch.mode: turboquant` there is no overlay,
  and with `auto` a worktree with a base uses exact search.
- pix writes to the Git directory. If that is not allowed, the worktree stores a complete index.
