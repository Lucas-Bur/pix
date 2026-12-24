# 0016: AST-aware and token-aware chunking

## Status

Accepted

## Context

Fixed line windows can split functions and classes, reducing retrieval quality. Embedding tokenizers
can also silently truncate oversized inputs, and Dense and Sparse tokenizers do not necessarily count
the same source text identically. ADR-0014 already chose native N-API tree-sitter and established the
shared extension registry for parser dispatch.

## Decision

- Reuse each extension registry entry's parser for chunking.
- Use the syntax tree only to suggest cut positions. The chunks are a partition of the file: each
  part starts where the previous one ended and the last one ends at the end of the file, so text that
  no named node covers is still indexed. Whitespace between chunks is dropped, and a chunk starts at
  its first line with text.
- Count tokens with the larger count from the active Dense and Sparse tokenizers, with special tokens
  included and tokenizer truncation disabled.
- Cut between child nodes that have a structure of their own. Comments, decorators, and attributes
  belong to the declaration after them.
- Support TypeScript, JavaScript, TSX, JSX, Python, Rust, Java, Kotlin, Go, C, C++, and C#. `.h` files use the C++ grammar.
- Split the file along its child nodes until every part fits, then along source lines, then at
  whitespace and punctuation. Afterwards greedily join adjacent parts up to the limit. An unsplittable
  leaf is skipped and reported rather than aborting the index refresh.
- If the text before the body of a node fits into a chunk, cut only from the body on, so that the name
  and the parameters stay with the first statements. A node with a name that has to be split starts a
  new chunk instead of filling up the previous one. Starting a new chunk for every split node left
  many tiny chunks.
- Use the tree even if it contains syntax errors, because tree-sitter keeps the structure around them.
  Fall back to token-aware line chunking when no parser exists or the parser finds no structure at all.
  `overlapLines` applies only to this fallback; AST chunks do not overlap.
- Split Markdown at `#` headings outside of fenced code and join neighbouring sections up to the limit. In
  four sets of documents, two of them German, the wanted section was among the first five results for 63
  to 77 % of 150 headings each with chunks along lines, and for 67 to 91 % with this rule. Chunks for
  every single section found some decisions worse, because short sections lose their context. A line
  scanner is enough to find headings, so there is no Markdown parser. It does not recognize headings that
  are underlined with `===` or `---`. `overlapLines` does not apply to Markdown.
- Derive the effective cap from optional configured `chunkTokens` and the Dense/Sparse
  `maxInputTokens`. `maxInputTokens` must not exceed the corresponding hard model limit.
  `TokenLimitError` rejects any input that still exceeds an adapter limit before inference.
- Persist non-fatal parser and skip events as `IndexDiagnostic` entries in the SQLite metadata and
  expose them through `pix index --json` and `pix status --json`.
- Keep the persisted `Chunk` schema unchanged. Chunk IDs use exact source ranges.

## Rationale

Cuts between AST nodes keep declarations whole as long as they fit into a chunk. Greedy
packing avoids the tiny-chunk overhead of one embedding per node, while tokenizer-aware fallback keeps
inputs inside both active model contracts. Diagnostics name skipped leaves and files that were split
along lines, without losing the rest of the index. A syntax error inside an otherwise usable tree is
not reported, because it only makes the cut positions around it less precise. Reusing the extension registry keeps parser
selection in one place.

C, C++, and C# were measured with 180 queries about eShop, LevelDB, and libuv, in points of the objective in
[BASELINE.md](../../benchmarks/BASELINE.md#fit-with-harder-questions-and-gradient-descent):

| Queries                                       | Gain | 95 % interval |
| --------------------------------------------- | ---: | ------------: |
| all                                           |  1.8 |   -0.8 to 4.5 |
| question, keywords, and name, as agents write |  4.2 |    0.2 to 8.7 |
| question alone                                | -3.0 |   -7.6 to 1.4 |
| libuv (C)                                     |  4.5 |    0.2 to 9.5 |
| LevelDB (C++)                                 |  1.2 |   -2.1 to 4.9 |
| eShop (C#)                                    | -0.3 |   -5.4 to 5.1 |

With the names from the parser but chunks along lines, the gain is 0.9 points. The three grammars raise the installed size
from 136 to 249 MB. SQL has no parser, because the maintained grammar generates its code during the installation.

## Consequences

AST-supported source receives semantic boundaries without producing tiny embeddings for each import or
declaration, and no embedding call relies on silent tokenizer truncation. Unsupported or temporarily
malformed source remains indexable where safe; diagnostics identify skipped leaves. Results
name the declaration around a partial chunk at query time (ADR-0017). Hierarchical embeddings and result
auto-merging require new persisted metadata and remain separate follow-up slices of issue #83.
