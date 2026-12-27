# Coding Standards for pix

## TypeScript Rules

- NO `as any`, `as never`, `as unknown` — fix underlying types
- Use `Option<T>` internally, `T | null` at boundaries (React state/props, JSON, external APIs)
- Every interface, type, and exported function MUST have JSDoc
- Use `.js` extension in TypeScript imports (required by `moduleResolution: nodenext`) — not `.ts`

## Code Structure

- `src/cli.ts` = command composition (root + subcommands)
- `src/index.ts` = wiring (layers + runtime)
- One command per file: `src/commands/<name>.ts`
- Attach each command's services with `Command.provide`. Keep command-layer modules behind
  `loadLayer(() => import(...))`: layers build lazily, but static ESM imports still load eagerly and regress CLI startup.
- Define cross-cutting CLI settings once with `GlobalFlag.Setting` on the root command. Consume their
  values from the Effect context instead of repeating local flags or inspecting raw arguments.
- Give every public command and flag generated-help metadata. Use descriptions, unit-bearing
  metavariables, visible defaults, and focused examples.
- Report command failures with `reportError`. `src/cli-errors.ts` prints everything that fails outside a handler,
  so stdout contains only JSON with `--json` and no error appears twice or with a stack trace. Only a
  crash, which is a bug in pix, prints its stack trace, on stderr.
- If a follow-up step fails after the main result succeeded, like the copy in `pix query --copy`, still print the result.
  With `--json`, one object contains the result and the fields of `formatError`. Mark the error with `markReported`, so
  that `reportError` does not print it again.
- Every command writes its messages to `.pix/logs`. `Display.text` logs only its second argument. Pass what helps to see
  what happened, but no source text.
- A command that must not change files sets `WritesEventLog` to false and reads SQLite databases with `readDatabase` in
  `src/services/setup-inspector.ts`, because even a read-only connection creates files next to a WAL database.
- A new requirement of pix, such as another model, directory, or server, needs a check in `pix doctor`.
- Error messages name the affected file or setting and the next step. MCP clients see only `message`.
- Name boolean flags positively and let Effect generate their `--no-*` form. For example, define
  `content` with a true default so users can pass `--no-content`; do not define a boolean named
  `no-content`, which would also generate the nonsensical `--no-no-content` form.
- Validate CLI values with the same domain Schemas used by other transports. Transform structured
  inputs in the flag definition so handlers receive domain values, and derive handler input with
  `Command.Command.Config.Infer` instead of mirroring flag fields in a manual type.
- Co-located tests: `<file>.test.ts` next to source
- Low-level SQLite migration/schema tests that need raw SQL use `<file>.migration.test.ts` as an explicit exception to the public-interface-only test rule.

## CLI Packaging

- Dependencies fully bundled by `vp pack` stay in `devDependencies`; packages imported by the
  generated `dist` files belong in `dependencies`.
- Native or platform-selected packages must remain external and be verified through an npm tarball
  installed in a clean project.
- A singleton runtime and adapters that exchange its values must share one bundle boundary: bundle
  them together or externalize them together. Never leave an adapter external when its peer runtime
  is bundled.
- Grammars are not dependencies of the package. Pin a new one in `src/domain/parsers.ts` and as an exact dev
  dependency with the same version. Its package needs a native module for every system that pix supports.
- Native code that reads untrusted documents runs in a process of its own with limits for time and memory, like the PDF
  parser in `src/services/pdf-parser.ts`.
- Native dependencies with install scripts, including transitive ones, must be explicitly enabled
  in `pnpm-workspace.yaml#allowBuilds` and verified with a clean pnpm 11 install.
- Fallow analyses source imports, not Vite+ bundle boundaries, so bundled dev dependencies can appear
  as `dev dependencies used in production`. Do not move them solely to silence that finding. The PR
  regression gate is `vp run lint:fallow:ci`; the full `vp run lint:fallow` remains the health report.

## Simplicity and Derivation

- Prefer less code over defensive abstraction. Add a helper, factory, interface, or type only when it removes real duplication across current call sites.
- Do not introduce single-use factories or wrapper helpers around one-liners. Inline direct library calls when that matches nearby code.
- Keep command files close to the existing command style: declare CLI config, call services/use cases, handle display/errors. Shared behavior belongs in a small sibling module, not by importing one command from another.
- Derive types from the source of truth instead of writing parallel interfaces. For CLI input, derive from `Command.Command.Config.Infer<typeof config>`. For persisted JSON, derive from `Schema` definitions.
- At filesystem and process boundaries, validate owned data with `Schema`. Do not hand-roll JSON shape checks when an Effect Schema can define the boundary and provide the type.
- Avoid maintaining the same option fields in several places. If query flags, alias persistence, and execution need the same fields, expose the smallest shared config/schema and derive the rest.
- Runtime-only flags such as output mode should stay runtime-only. Do not persist them unless the domain explicitly says they are part of the saved concept.
- Do not suppress `fallow` findings to make gates pass. Complexity reports are architectural signals and must stay visible unless the code is actually refactored.
- Before extracting code, apply the deletion test: if deleting the abstraction makes the code clearer and does not duplicate meaningful behavior, the abstraction should not exist.

## Effect-TS Rules

- Use the public module paths for Effect v4 integrations, such as `effect/cli` and `effect/sql`.
- Give boolean flags an explicit default when omission should resolve to a boolean.
- In MCP, reserve tool `dependencies` for request-scoped services. Capture shared application
  services when building the handler layer so every call reuses the process-level services.
- Declare tool failures as a `Schema.TaggedError` with a `message`. Effect sends that message as plain
  text, but any other failure, including a string, as JSON.
- MCP `2026-07-28` requests carry their own protocol metadata, older versions start with an
  initialization handshake. Test stdio calls both ways and verify that closing stdin ends the process
  scope.
- Effect's stdio server cannot stop while its output is stuck. Start it with `launchForClient`, not with `Layer.launch`.
- Use `Effect.gen` for imperative-style Effect code
- Use `Effect.tryPromise` for async operations that can fail
- Use `Data.TaggedError` for typed errors (e.g., `ConfigError`)
- Provide services via `Effect.provide(layer)`, not direct imports
- Compose layers with `Layer.merge(Layer1, Layer2)` or `Layer.provideMerge(L1, L2)` (takes exactly 2 args — chain for more)
- Never use try-catch in Effect.gen — Effect failures are returned as exits
- Never use `Effect.sync` for file operations — use `Effect.try`/`Effect.tryPromise`
- Use `return yield*` when yielding errors or interrupts in Effect.gen
- NEVER use `Effect.log*` — errors must flow through return types or the error channel

- Access services from the Effect environment inside Effect workflows. Pass services as function parameters only for pure helpers or deliberately dependency-free functions.
- Move a large step of a use case into a module that captures its services once and returns the step, like `makePrepareFiles`
  in `src/application/prepare-files.ts`. It needs no `Context.Service`, because nothing replaces it.
- Prefer named reusable effects only when they are reused or clarify a workflow. Do not wrap a single inline operation in a local `() => Effect...` function just to call it once.
- Use `Effect.fn` for named, reusable workflows where tracing/diagnostics or a stable semantic boundary help. Do not use it as ceremony for trivial one-off local code.
- If an effect does not need runtime parameters and is used once, inline it. If it needs parameters, a plain function returning `Effect` is fine.

### Schema Patterns for Effect Schema

Use `Schema.Struct` with inferred types (no duplicate interfaces):

```typescript
const MySchema = Schema.Struct({ ... })
type MyType = typeof MySchema.Type
```

| Desired behavior            | Schema pattern                                                   | Example                             | Use when                                                   |
| --------------------------- | ---------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| Required, non-null          | `Schema.String`                                                  | `name: string`                      | Field must always be present and have a real value         |
| Optional, non-null          | `Schema.optional(Schema.String)`                                 | `name?: string`                     | Field may be omitted, but if present must be a string      |
| Required, nullable          | `Schema.Union([Schema.String, Schema.Null])`                     | `name: string \| null`              | Key must exist, but value may explicitly be null           |
| Optional + nullable         | `Schema.optional(Schema.Union([Schema.String, Schema.Null]))`    | `name?: string \| null`             | Field may be missing, and if present can be string or null |
| Optional with exact typing  | `Schema.optionalKey(Schema.String)`                              | `chunkConcurrency?: number` (exact) | Precise optional-field typing/encoding (config fields)     |
| Optional + nullable + exact | `Schema.optionalKey(Schema.Union([Schema.String, Schema.Null]))` | `note?: string \| null` (exact)     | Both missing-key support and exact optional semantics      |

Config validation is strict (`Schema.optionalKey`). Chunk validation is non-blocking (skip malformed lines, return errors in the success value).
Use `Schema.Finite` for domain, transport, and persisted numbers unless `NaN` or infinity is an
explicit part of the model. Layer integer or range checks on that finite base.

### Effect Tooling

- Vite+ remains the runner and primary `vp check` toolchain.
- TypeScript 7 provides the native TypeScript-Go compiler and language server binary.
- `@effect/tsgo` supplies Effect diagnostics; run them through `vp run lint:effect*`.
- Keep the `tsconfig.json` plugin name `@effect/language-service`; it is the internal plugin
  identifier expected by `@effect/tsgo`, not an npm dependency.
- Use `@effect/vitest` test APIs for Effect-returning tests. Import `vi` from `vitest` where static
  `vi.mock` transformation requires the canonical Vitest module.
- Inline `@effect/vitest` and deduplicate `vitest` in Vite test configs so the adapter uses the
  runner's Vitest instance even when the lockfile resolves more than one peer context.

### Error Propagation in Services

When a use case delegates to a port method with errors in its type (e.g., `IndexStore.getStatus() → PlatformError`), the use case method must also declare those errors:

```typescript
// WRONG: use case declares never, but port has PlatformError
const getStatus = (): Effect.Effect<StatusResult, never> => ...

// RIGHT: use case mirrors the port's error type
const getStatus = (): Effect.Effect<StatusResult, PlatformError> => ...
```

## @effect/platform Quirks

- `FileSystem.Info.mtime` is `Option<Date>`, not `Date | undefined` — use `Option.map` to extract
- `FileSystem.Info.size` may be a branded `Size` type, not plain `number` — use the platform-provided numeric conversion at the boundary.

## Stream Safety

- Always bound consumption of streams
- Use `Stream.take(infiniteStream, N)` or `Effect.timeout("5 seconds")`

## TDD Process

- Vertical slices: test1 → impl1, test2 → impl2 (NOT horizontal)
- Test behavior, not implementation
- Test through public interfaces only
- One test at a time (RED → GREEN → refactor)
- Tests should survive internal refactoring

## Research Rule

- When you don't know the API → start a subagent to research
- Don't guess or use `as any` as workaround
- Read `.d.ts` files in `node_modules` for correct types
- Read `node_modules/effect/AGENTS.md` when the installed version provides it; otherwise inspect
  `node_modules/effect/src/` for Effect API details
