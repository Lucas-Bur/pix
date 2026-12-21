# Behavioral Rules for pix

## GitHub Issue Management

- When closing an issue, ALWAYS check/update acceptance criteria checkboxes `[ ]` → `[x]`
- Include summary of what was done (commits, test count, checks passed)
- Use `gh issue close --comment "..."` with checked boxes
- NEVER close an issue with unchecked boxes if work is actually done

## Documentation Requirements

- If you add/change a pattern → update relevant `docs/rules/` file
- If you learn something new → add to appropriate rules file
- Keep it concise, not a novel
- Explain magic values (e.g., `schema: "1"` = MVP schema version)
- Config interfaces must explain each field's purpose

## Toolchain Maintenance

- Use Vite+ commands for project package and quality operations; do not invoke pnpm directly.
- Keep the project and CI on the `packageManager`-pinned pnpm major.
- Keep pnpm 11 workspace settings and native-script approvals in `pnpm-workspace.yaml`.
- Run Effect diagnostics through the package scripts backed by `@effect/tsgo`; the
  `@effect/language-service` name remains only as the embedded `tsconfig.json` plugin identifier.

## Config Design

- Think through each field: what is it? why is it there?
- File observations in `IndexStore` = mtime, size, and content hash used for incremental indexing
- Document purpose and format of each field clearly
- Persist CLI settings in the same project ConfigStore used by MCP. Reject a query against a stale Dense runtime when its configured settings changed. Resolve reranking settings per query.
- Start managed llama.cpp presets on a free loopback port and tie the process to the CLI or MCP scope. Verify pinned downloads and leave explicitly configured servers under the caller's control.

## Embedding Benchmarks

- Compare runtimes on identical texts and separate model load, warm request latency, and batch throughput.
- Record model artifacts, weight formats, and actual device placement. Verify retrieval quality on the same corpus before promoting a new Dense model or backend.
- Test the exact artifact and output contract on the target runtime. Dense vectors, learned sparse weights, projected token vectors, and rank scores require different serving contracts.
- Check candidate recall at the reranker input cutoff separately from final ranking quality. Use production token limits and fixed candidate pools when measuring reranking.

## Hexagonal Architecture (Goal)

- Domain models and contracts avoid infrastructure I/O; pure transformations remain dependency-light
- Ports (`Context.Service` in `src/domain/ports.ts`) define what the application needs
- Adapters (`src/services/`) implement ports as `Effect.Layer`
- Dependency injection via Effect layers
- Current state:
  - Ports exist for: ConfigStore, Scanner, ContentExtractor, Chunker, IdentifierExtractor, Embedder, SparseEmbedder, IndexStore, Display, Clipboard, QueryAliasStore, ModelRegistry, DeviceDetection
  - Each port has at least one live adapter; most have a test/fake adapter too
