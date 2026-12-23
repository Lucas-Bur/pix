# Hexagonal Architecture & DDD for pix

## Status

Accepted

## Context

pix started with services in a flat `services/` directory calling each other directly. As the codebase grew, this created tight coupling and made unit testing each service in isolation impractical. We needed a structure that:

- Allows testing use cases with mock infrastructure (no models, no filesystem)
- Keeps business logic independent of I/O concerns
- Leverages Effect's `Context.Service` for dependency injection natively
- Follows DDD layer separation: Domain → Application → Infrastructure

## Decision

We adopt hexagonal architecture (ports & adapters) with three DDD layers:

### Domain Layer (`src/domain/`)

Domain models and contracts — no infrastructure I/O. Lightweight Effect primitives are used for
schemas, typed errors, and `Context.Service` ports. Contains:

- **Entities**: `Config`, `Chunk` — structured data with identity
- **Value objects**: `Embedding` — identified by value, immutable
- **Ports**: `Context.Service` interfaces in `src/domain/ports.ts` defining what the application needs, for example `ConfigStore`, `Embedder`, and `IndexStore`
- **Error types**: `AllConfigErrors`, `ModelLoadError`, `InferenceError`, `ChunkerError`, `StoreError`, `ClipboardError`, `InteractiveError`

### Application Layer (`src/application/`)

Use cases implemented as `Context.Service` classes. Each declares its dependencies via `yield* Port` and contains pure orchestration logic — no filesystem access, no model calls, no shell commands:

- `InitProject` — writes default config
- `IndexProject` — scan → chunk → embed → store pipeline
- `QueryProject` — embed query → search store
- `GetStatus` — read index statistics
- `ResetIndex` — delete index files

Use cases are testable with mock adapters and are covered by co-located application tests.

### Infrastructure Layer (`src/services/`)

Concrete adapters implementing the domain ports:

- `ConfigStoreLive` — reads/writes `.pix/config.json` via Effect `FileSystem`
- `ScannerLive` — Effect `FileSystem` traversal with `.gitignore`-aware scanning
- `ChunkerLive` — splits source files into Chunks
- `EmbedderLayer` (`src/layers/embedder-layer.ts`) — embeds through a llama.cpp server, see [ADR 0031](./0031-llama-cpp-only.md)
- `SqliteIndexStoreLive` — transactional `.pix/index.db` plus native vector search

Each adapter is an `Effect.Layer` providing its corresponding `Context.Service`.

### Composition Root (`src/index.ts` and `src/layers/`)

`src/index.ts` provides the platform services and starts the CLI. Each command loads its own layer from
`src/layers/` when it runs. `commandLayer` feeds the infrastructure layer into the use case, and
`FullInfraLayer` merges the adapters that indexing and searching need.

## Rationale

- **Effect-native**: `Context.Service` + `Layer` are first-class DI primitives — no external DI library needed
- **Testability**: Application use cases can be tested by providing mock layers (e.g., in-memory IndexStore) without models or filesystem
- **Separation of concerns**: Domain has no infrastructure I/O; Application reaches infrastructure only through service contracts
- **Reversible**: Each port can be swapped independently — e.g., [ADR 0031](./0031-llama-cpp-only.md) replaced ONNX Runtime with llama.cpp behind the same `Embedder` port
- **CLI independence**: Commands depend only on application layer use cases, not on services directly

## Consequences

- **Positive**: The complete test suite covers the use cases and adapters; adding new infrastructure providers is straightforward
- **Positive**: Layer graph is explicit and lives in `src/layers/` — wiring is auditable in one directory
- **Negative**: More files and indirection than a flat service directory; ports must be kept in sync with adapters
