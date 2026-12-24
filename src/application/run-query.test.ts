import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"
import { vi } from "vitest"

import { indexFixtures, indexSeed } from "../../tests/test-utils/command.js"
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { defaultEmbedderLayer, testLayer } from "../../tests/test-utils/testLayer.js"
import { ModelLoadError } from "../domain/errors.js"
import { Embedder, IndexStore, ProjectRegistry, ProjectSearch } from "../domain/ports.js"
import type { QueryRequest } from "../domain/query.js"
import { BASE_WEIGHTS } from "../domain/retrieval.js"
import { ScannerLive } from "../services/scanner.js"
import { SqliteIndexStoreBase } from "../services/sqlite-index-store.js"
import { queryCurrentProject, runQuery } from "./run-query.js"

it.effect("runQuery skips the full snapshot until a file changes", () =>
  Effect.gen(function* () {
    const reads = yield* Ref.make(0)
    const storeLayer = Layer.effect(
      IndexStore,
      Effect.gen(function* () {
        const store = yield* IndexStore
        return {
          ...store,
          loadIndexSnapshot: (contract) =>
            Ref.update(reads, (n) => n + 1).pipe(Effect.andThen(store.loadIndexSnapshot(contract))),
        }
      }),
    ).pipe(Layer.provide(SqliteIndexStoreBase))
    const query = runQuery({ query: "refreshMarker", top: 1 })
    yield* Effect.gen(function* () {
      const fs = yield* FileSystem
      yield* query
      yield* Ref.set(reads, 0)
      expect((yield* query).indexRefresh.kind).toBe("none")
      expect(yield* Ref.get(reads)).toBe(0)

      yield* fs.writeFileString("src/a.ts", "export const refreshMarker = 42")
      const changed = yield* query
      expect(changed.indexRefresh.kind).toBe("incremental")
      expect(changed.results[0].text).toContain("refreshMarker")
      expect(yield* Ref.get(reads)).toBe(1)
      expect((yield* query).indexRefresh.kind).toBe("none")
      expect(yield* Ref.get(reads)).toBe(1)
    }).pipe(
      Effect.provide(
        testLayer({
          contents: {
            ".pix/config.json": makeConfigJson(),
            "src/a.ts": "export const original = 1",
          },
          scannerLayer: ScannerLive,
          indexStoreLayer: storeLayer,
        }),
      ),
    )
  }),
)

it.effect("runQuery refreshes the index and returns ranked results", () =>
  Effect.gen(function* () {
    const response = yield* runQuery({ query: "test", top: 1, noContent: true })

    expect(response.indexRefresh.kind).toBe("none")
    expect(response.results).toHaveLength(1)
    expect(response.results[0].text).toBeNull()
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures, indexSeed }))),
)

it.effect("a project returns the weights of its query for the merge with other projects", () =>
  Effect.gen(function* () {
    const { weights } = yield* queryCurrentProject({ query: "test", noContent: true })

    expect(Object.keys(weights ?? {})).toEqual(Object.keys(BASE_WEIGHTS))
    expect(weights).not.toEqual(BASE_WEIGHTS)
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures, indexSeed }))),
)

it.effect("runQuery applies the shared response character budget", () =>
  Effect.gen(function* () {
    const response = yield* runQuery({ query: "test", top: 1, maxCharacters: 20 })

    expect(response.results).toHaveLength(1)
    expect(response.results[0].text).toContain(" [...]")
    expect(response.warnings).toEqual([
      { _tag: "TextTruncated", maxCharacters: 20, omittedResults: 0 },
    ])
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures, indexSeed }))),
)

it.effect("runQuery starts the Dense model early and leaves its failure to the embedding", () =>
  Effect.gen(function* () {
    const starts = yield* Ref.make(0)
    const embedderLayer = Layer.effect(
      Embedder,
      Effect.map(Embedder, (embedder) => ({
        ...embedder,
        prepare: Ref.update(starts, (count) => count + 1).pipe(
          Effect.andThen(new ModelLoadError({ model: "test", message: "failed" })),
        ),
      })),
    ).pipe(Layer.provide(defaultEmbedderLayer))
    const response = yield* runQuery({ query: "test", top: 1, noContent: true }).pipe(
      Effect.provide(testLayer({ contents: indexFixtures, indexSeed, embedderLayer })),
    )
    expect(response.results).toHaveLength(1)
    expect(yield* Ref.get(starts)).toBe(1)
  }),
)

const projectsLayer = (requests: QueryRequest[], identities: Readonly<Record<string, string>>) =>
  testLayer({
    projectRegistryLayer: Layer.mock(ProjectRegistry, {
      resolve: (name) => {
        const [root, ...directory] = name.replace("./", "").split("/")
        return Effect.succeed([{ root: `/${root}`, directory: directory.join("/") }])
      },
    }),
    projectSearchLayer: Layer.succeed(ProjectSearch, {
      search: (root, request) => {
        requests.push(request)
        return Effect.succeed({
          root,
          excludedRepositories: [{ directory: "", names: ["api", `hidden${root.slice(1)}`] }],
          dense: { model: "f2llm-v2-80m", identity: identities[root] ?? "f2llm" },
          indexRefresh: {
            kind: root === "/notes" ? "incremental" : "none",
            processedFiles: 1,
            reusedFiles: 2,
            cacheHits: 3,
            cacheMisses: 4,
          },
          results: [1, 2].map((rank) => ({
            rank,
            score: 1 / rank,
            channels: { dense: (root === "/notes" ? 0.8 : 0.4) / rank },
            pathWeight: 1,
            file: `${rank}.md`,
            startLine: 1,
            endLine: 1,
            text: "x".repeat(50),
            contextBefore: null,
            contextAfter: null,
          })),
          validationErrors: [],
          warnings: [{ _tag: "ParsersMissing", parsers: [{ parser: "go", files: 2 }] }],
        })
      },
    }),
  })

it.effect("a root inside a project limits the search to that directory", () => {
  const requests: QueryRequest[] = []
  return Effect.gen(function* () {
    yield* runQuery({ query: "test", roots: ["work/notes", "work/docs"], onlyPath: ["*.md"] })
    yield* runQuery({ query: "test", roots: ["work/notes", "work"], onlyPath: ["*.md"] })
    expect(requests.map(({ onlyPath }) => onlyPath)).toEqual([
      ["/notes/**/*.md", "/docs/**/*.md"],
      ["*.md"],
    ])
  }).pipe(Effect.provide(projectsLayer(requests, {})))
})

it.effect("runQuery searches every root once and ranks the results together", () => {
  const requests: QueryRequest[] = []
  return Effect.gen(function* () {
    const response = yield* runQuery({
      query: "test",
      roots: ["notes", "api", "./notes"],
      onlyPath: ["*.md"],
      top: 3,
      maxCharacters: 90,
    })
    expect(requests).toEqual([
      { query: "test", onlyPath: ["*.md"], top: 3 },
      { query: "test", onlyPath: ["*.md"], top: 3 },
    ])
    expect(response).not.toHaveProperty("root")
    expect(response.indexRefresh).toEqual({
      kind: "incremental",
      processedFiles: 2,
      reusedFiles: 4,
      cacheHits: 6,
      cacheMisses: 8,
    })
    // "/api" is one of the searched roots.
    expect(response.excludedRepositories).toEqual([
      { directory: "", names: ["hiddennotes"] },
      { directory: "", names: ["hiddenapi"] },
    ])
    expect(response.results[0]).toMatchObject({ rank: 1, root: "/notes", file: "1.md" })
    expect(response.results).toHaveLength(2)
    expect(response.results[1]!.text).toContain(" [...]")
    expect(response.warnings).toContainEqual({
      _tag: "ParsersMissing",
      parsers: [{ parser: "go", files: 4 }],
    })
  }).pipe(Effect.provide(projectsLayer(requests, {})))
})

it.effect("runQuery rejects roots with different Dense models", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(runQuery({ query: "test", roots: ["notes", "api"] }))
    expect(error.message).toContain("/notes and /api use different embedding models")
  }).pipe(Effect.provide(projectsLayer([], { "/api": "other" }))),
)

it.effect("runQuery fails when a pattern matches no repository", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(runQuery({ query: "test", roots: ["repos/*"] }))
    expect(error.message).toBe("There is no Git repository in repos/*")
  }).pipe(
    Effect.provide(
      testLayer({
        projectRegistryLayer: Layer.mock(ProjectRegistry, { resolve: () => Effect.succeed([]) }),
      }),
    ),
  ),
)

it.effect("runQuery names each missing parser once", () =>
  Effect.gen(function* () {
    const query = runQuery({ query: "anything" })
    expect((yield* query).warnings).toEqual([
      { _tag: "ParsersMissing", parsers: [{ parser: "typescript", files: 1 }] },
    ])
    expect((yield* query).warnings).toEqual([])

    const fs = yield* FileSystem
    yield* fs.writeFileString("src/b.ts", "export const b = 1")
    expect((yield* query).warnings).toEqual([])
    yield* fs.writeFileString("src/c.py", "c = 1")
    expect((yield* query).warnings).toEqual([
      { _tag: "ParsersMissing", parsers: [{ parser: "python", files: 1 }] },
    ])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson(), "src/a.ts": "export const a = 1" },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.provide(
      Layer.effectDiscard(
        Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("PIX_PARSER_DIR", "/nonexistent")),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        ),
      ),
    ),
  ),
)
