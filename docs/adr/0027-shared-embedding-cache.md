# 0027: Shared embedding cache

## Status

Accepted. Replaces the per-project `embedding_cache` and `sparse_embedding_cache` tables from ADR-0017 and
ADR-0018.

## Context

Embeddings were only reused inside one project. A second checkout or a new worktree computed every vector
again, although nearly all chunks were the same.

## Decision

- One SQLite file per user, `embeddings-1.db` next to the model directory, holds the Dense and Sparse vectors
  of all projects. The number is the format version.
- The key is a hash of the chunk content hash and the complete Dense or Sparse contract. Different models,
  revisions, dimensions, or dtypes never share an entry.
- `pix index` looks up only the chunks it needs and saves new vectors after every batch. An interrupted run
  continues where it stopped.
- The cache is optional. If it is missing, locked for more than a second, or turned off, pix computes the
  vectors. A damaged file is replaced.
- Above 1 GiB, the fifth of the entries that was not used for the longest time is removed.
- Migration 008 drops the tables in `.pix/index.db`. Active vectors stay in the project index.

## Chunk boundaries

Chunking counts tokens and took most of the remaining time, so the same file also keeps the chunk
boundaries and parser diagnostics of each source file. Their key contains the file content hash, extension,
both model contracts, chunk settings, and the pix version, because a release can change the chunker. Files
with a skipped chunk are always split again, because that diagnostic names the file.

## Evidence

WSL2 with an NVIDIA GPU, the pix repository with 1738 chunks, models already loaded. The first column is the
state before this decision, and before the chunker counted fewer tokens:

| Full index of a new checkout            | Before | With the cache |
| --------------------------------------- | -----: | -------------: |
| Nothing cached                          |   73 s |        63-70 s |
| Same commit as an indexed checkout      |   73 s |          2.2 s |
| Two commits older, 52 chunks to compute |   73 s |          6.3 s |

The cache file took 5.5 MB. The index with cached entries has the same chunks and diagnostics, and a query
returned the same results and scores.

## Consequences

- The file contains hashes, vectors, and chunk positions, no source text or paths. Vectors still allow conclusions about the
  text, so the file is readable only by its owner.
- `pix cache clear` affects all projects. Existing indexes keep their vectors.
- While working on the chunker itself, use `PIX_EMBEDDING_CACHE=off` or clear the cache. The version does not
  change between local builds.
- Vectors from indexes built before this change are not copied into the cache.
- With an own llama.cpp server, the configured `artifact` identifies the model. Two projects that use the
  same value for different models would share wrong vectors.
