# 0013: Identifier-based scoring channels

## Status

Accepted

## Context

[ADR-0009](0009-hybrid-search.md) established hybrid retrieval via RRF with two channels: BM25 lexical and dense semantic. This works well for _conceptual_ queries ("retry logic") but underperforms for _named-symbol_ queries in code — a user who knows the identifier `DtypeMismatchError` expects its definition to rank #1, but embeddings match "dtype error mismatch" semantically and the exact name match is buried.

Issue #130 (exact-name identity channel) and #131 (camelCase split channel) closed this gap. This ADR captures the architectural decisions behind how those channels fit into the existing scoring architecture.

## Decision

Add two identifier-based scorers next to BM25 and Dense. Learned Sparse followed as the fifth channel in
[ADR-0020](0020-learned-sparse-retrieval.md).

| Channel                 | Scorer          | Signal                                            |
| ----------------------- | --------------- | ------------------------------------------------- |
| Identity (exact name)   | `rankIdentity`  | the query names an identifier                     |
| CamelCase (split match) | `rankCamelCase` | the words of the query appear in identifier names |

The evidence router sets the weight of every channel per query, see
[ADR-0019](0019-evidence-based-fusion-and-optimization-profiles.md). The constant weights of the first
version no longer exist.

Both identifier channels consume a pre-built two-map index persisted in `.pix/index.db`:

- `exact: Map<lowercased name, chunkIndex[]>` — full name match
- `split: Map<lowercased constituent word, chunkIndex[]>` — per-word match

The map shape uses plain `Record` (not `Map`) for direct JSON serialization at the storage boundary, consistent with `Bm25Index`.

A query names an identifier if it consists of nothing else, or if it contains the name in a spelling that
prose does not use: `runQuery`, `HTTPException`, or `max_size`. Every word in backticks counts too, so
`` `tokenize()` `` names `tokenize`. Plain words of a question do not count.

`chunkIndex` here is **global** — the chunk's persisted SQLite `ordinal` (and equivalently its position among all prepared chunks at index time), NOT the per-file `idx` field the chunker assigns. The query-time scorers resolve `chunkIndex` against `entryMap`, which is keyed by the same ordinal. Mixing the two scopes silently biases identity/camelcase matches toward whichever file was indexed first, since two different files' chunks (both at per-file `idx 0`) would otherwise collide on global index 0.

`IdentifierKind` is a language-agnostic three-category vocabulary: `"function" | "type" | "value"`. Each tree-sitter grammar's specific node types (e.g. `function_declaration`, `class_declaration`, `variable_declarator`) are mapped onto this vocabulary at extraction time via a per-language `mapKind` table.

The retrieval channel layout is defined in `src/domain/retrieval.ts`; query routing consumes the
validated production configuration from that module.

## Rationale

**Why RRF channels, not a post-rank rerank** (e.g. the cross-encoder in #101): RRF is a trivial composition. Adding a new channel is one new pure function wired into `fuseResults`. A post-rank rerank adds a model dependency, ~10–50× query latency, and a separate training/evaluation story. We can add a cross-encoder later as another channel without disturbing the existing five-channel seam.

**Why production configuration, not user config**: Weights are a tuning surface, not a user-facing
setting. Benchmark-owned candidates are validated before the promoted configuration is written into
the domain module; runtime callers do not need to understand the search procedure.

**Why identifier signals remain explicit**: Exact-name and CamelCase matches are content signals, while
BM25, Dense, and Sparse are broader lexical-semantic channels. The evidence router keeps those signals
visible and independently adjustable.

**Why two maps, not one with match logic at query time**: Storing the split map pre-computed makes the camelCase scorer a `Record` lookup per constituent word (O(1) per word). A single-map design with a list of "constituent words" per name would force the scorer to walk the full index for every query, which doesn't scale.

**Why language-agnostic `IdentifierKind` with 3 categories**: Code across languages shares three conceptual categories: callable (function/def/fn/method), type (class/struct/enum/interface/trait), data binding (const/let/var/static). Mapping tree-sitter's per-grammar node types (`function_declaration` vs `function_item` vs `function_definition`) onto this vocabulary at extraction time keeps the storage shape and scorers language-agnostic. The MVP scorers do not differentiate by `kind`; it is captured for future use cases (e.g. "find where this is imported", #85) without re-indexing.

**Why separate persisted payloads**: The BM25 index is built from chunk text via `buildBm25Index`. The identifier index is built from parsed ASTs. Their schemas remain independent even though SQLite commits both payloads atomically.

**Why the whole file is parsed instead of each chunk**: A part of a class or interface is not valid code on its own, so a parser that sees only the chunk misses most declarations in it. A TypeScript class with 120 methods had 18 of them in the index, a Go interface 33. `extractIdentifiers` therefore parses a changed file once and gives each name to the chunk that contains the offset of the name. If a declaration starts in one chunk and its name is in the next, the name counts for the next one. Overlapping chunks each get the name. Offsets are UTF-16 indexes into the source text, the same as chunk offsets, so the extractor needs no knowledge of how the chunker cuts. Names that only a fragment suggests, such as cut-off parameters or code examples in half a comment, are no longer indexed.

**What happens without a usable tree**: If the parser finds no structure in a file, the root of the tree is an `ERROR` node and declarations after the error can be missing. In this case the chunks are parsed as well and the names of both passes count. This is the case in 12 of 425 benchmark files of Effect.

## Consequences

- Five-channel fusion produces more competitive rankings; weights are now a first-class tuning surface in the production fusion configuration.
- Tree-sitter becomes a runtime dependency (deferred decision documented in [ADR-0014](0014-tree-sitter-identifier-extraction.md)).
- Identifier storage is small (a few KB per 1000 chunks) and grows linearly with identifier count, not chunk count.
- Flat-file indexes are rebuilt into SQLite once to obtain the current five-channel data.
- The `IdentifierKind` field is captured but not consumed by the MVP scorers. Future use cases (e.g. #85 call-graph queries) can filter on it without re-indexing.
- The five-channel architecture can accommodate additional channels (cross-encoder rerank from #101, future heuristics) through the same fusion seam.
