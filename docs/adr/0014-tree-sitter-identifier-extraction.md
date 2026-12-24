# 0014: Tree-sitter for AST-based identifier extraction

## Status

Accepted. Since [ADR-0035](0035-parsers-installed-on-request.md), users install the grammars with `pix parser` and they are no dependencies anymore.

## Context

Issue #130 (exact-name identity channel) and #131 (camelCase split channel) require extracting code identifier names (function, class, type, const, etc.) from source text at index time so the new scoring channels can match user queries against them.

The naive option is regex: `/\b(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g`. This captures the common cases but misses:

- Default exports: `export default function NAME`
- Decorated declarations: `@decorator class NAME`
- Computed names: `const NAME = ...`
- Generic type parameters: `function NAME<T>`
- Acronym boundaries: `XMLHttpRequest` vs `XML + Http + Request`

These edge cases are common enough in real code that a regex-based extractor would produce visibly wrong rankings for some queries. A full AST-based extractor is needed.

Issue #83 ("AST-aware chunking with tree-sitter") was opened for a related but larger goal: chunk at AST boundaries (function/class level) instead of line-based. That work was initially deferred to keep MVP scope small and was later adopted by ADR-0016.

## Decision

Adopt [tree-sitter](https://tree-sitter.github.io/tree-sitter/) as the parsing engine for identifier extraction. Specifically:

- `tree-sitter` (npm package) — the core parser runtime
- `tree-sitter-typescript` — the TypeScript/JavaScript/TSX grammar (covers `.ts`, `.tsx`, `.js`, `.jsx`)

The dependency is installed in `dependencies` (not `devDependencies`) because `pix index` invokes the parser at runtime. The native binary is platform-specific (linux-x64, linux-arm64, darwin-x64, darwin-arm64, win32-x64, win32-ia32) and shipped via the package's `prebuilds/` directory — users do not need a C++ toolchain to install pix.

Identifier extraction started with the **TypeScript grammar**, including JavaScript, TSX, and JSX extensions. Python, Rust, Java, Kotlin, Go, C, and C++ followed, each with its own package and `mapKind` table. The extension registry lists the supported extensions.

Identifier extraction is implemented in `src/lib/parsing/identifier-extractor.ts` as a pure function: `extractIdentifiers(parser, mapKind, text, chunks) → readonly Identifier[]`. `text` is the complete file, and `chunkIndex` in the result is a position in `chunks`. The per-language `mapKind` table (e.g. `typescriptMapKind` in `src/lib/parsing/typescript.ts`) maps tree-sitter node types onto the language-agnostic `IdentifierKind` vocabulary. The Effect port is `IdentifierExtractor` with one method, `extractIdentifiers(file, text, chunks) → Effect<readonly Identifier[]>`.

Tree-sitter always produces a (possibly partial) tree for malformed input, with `ERROR` nodes at unparseable positions. Declarations inside such a region can be missing. If the parser itself throws, the file has no identifiers. The chunker parses the same text and reports that case as a diagnostic.

## Rationale

**Why tree-sitter over alternatives**:

- **TypeScript Compiler API**: handles TypeScript perfectly, but TS-only. Python/Rust/Go would each need their own integration. Tree-sitter is the closest thing to a cross-language AST standard.
- **Babel parser (`@babel/parser`)**: well-tested for JavaScript and JS-flavored TS, but again language-specific.
- **Regex**: misses 20% of real-world cases (decorated classes, default exports, computed names, generic params). The 20% would visibly degrade rankings for the exact queries the new channel is designed to serve.
- **Hand-rolled recursive descent**: maximum control, no native dependency, but a multi-language implementation is months of work for diminishing returns.

Tree-sitter is the best trade-off: handles all the edge cases, works across many languages via separate per-grammar packages, and ships prebuilt native binaries per platform.

**Why the narrow scope (identifiers only, not chunking)**: AST-aware chunking (issue #83) is a larger architectural change — it would restructure how chunks are produced and stored, affecting the chunker, the storage shape, the query path, and the embedder pipeline. Extracting identifiers is a single new module with a clean boundary. The two concerns can be adopted independently; AST-aware chunking can be added later without revisiting the identifier extraction.

**Why the whole file is parsed**: See [ADR-0013](0013-identifier-scoring-channels.md). The first version parsed each chunk on its own and lost declarations in the middle of a class.

**Why `dependencies` (not `devDependencies`)**: `@huggingface/transformers` is already a runtime dep for the same reason — model artifacts loaded lazily, but the package must be installed for `pix index` to function. Tree-sitter follows the same pattern: a runtime-needed package that ships prebuilt binaries per platform.

**Why a downgrade to `0.21.x`**: tree-sitter `0.25.x` no longer ships prebuilt binaries in the `prebuilds/` directory — its install script runs `node-gyp rebuild`, which requires a C++ toolchain the user may not have. `0.21.x` keeps the prebuilt-binary distribution model. The prebuild approach is the right one for a CLI distributed via npm.

**Why extraction has no error type**: Malformed input gives a partial result, and a failed parser gives an empty one. Neither should stop the index.

## Consequences

- Tree-sitter is now a runtime dependency, adding ~5 MB to the published package (parsers + native binaries per platform, tree-shaken to only what's actually loaded).
- The extension registry is structured to accommodate additional languages: adding a new one means installing `tree-sitter-<lang>`, adding a `<lang>MapKind` table in `src/lib/parsing/<lang>.ts`, and adding entries to the `DEFAULT_EXTENSION_REGISTRY` for that language's file extensions.
- The chunker (ADR-0016) and the identifier extractor each parse a changed file. Chunks from the shared cache need only the second parse.
- The `parser` field of `ExtensionEntry` is `Parser | null`; unsupported extensions carry `null`, use line chunking, and have no identifiers.
- Identifier extraction runs once per changed file at index time. For the 425 Effect files of the benchmark it takes about 3 seconds, compared to 6 seconds when every chunk was parsed.
- The `Identifier` type captures `name`, `kind`, and `chunkIndex`. The `kind` field is language-agnostic (function/type/value). MVP scorers do not differentiate by `kind`; it is captured for future use cases (e.g. "find class definitions only" or "find where this is imported", #85) without re-indexing.
