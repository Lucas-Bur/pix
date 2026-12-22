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

## Evidence

WSL2 with an NVIDIA GPU, the pix repository with 1738 chunks, models already loaded:

| Full index of a new checkout            | Time | Embedding and writing |
| --------------------------------------- | ---: | --------------------: |
| Without the cache                       | 73 s |                  48 s |
| Same commit as an indexed checkout      | 26 s |                 0.8 s |
| Two commits older, 52 chunks to compute | 30 s |                 4.3 s |

The remaining time is almost entirely chunking. The cache file took 5.3 MB, and a query returned the same
results and scores with and without cached vectors.

## Consequences

- The file contains hashes and vectors, no source text or paths. Vectors still allow conclusions about the
  text, so the file is readable only by its owner.
- `pix cache clear` affects all projects. Existing indexes keep their vectors.
- Vectors from indexes built before this change are not copied into the cache.
- With an own llama.cpp server, the configured `artifact` identifies the model. Two projects that use the
  same value for different models would share wrong vectors.
