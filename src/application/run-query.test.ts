import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"

import { indexFixtures, indexSeed } from "../../tests/test-utils/command.js"
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { defaultEmbedderLayer, testLayer } from "../../tests/test-utils/testLayer.js"
import { ModelLoadError } from "../domain/errors.js"
import { Embedder, IndexStore } from "../domain/ports.js"
import { ScannerLive } from "../services/scanner.js"
import { SqliteIndexStoreBase } from "../services/sqlite-index-store.js"
import { runQuery } from "./run-query.js"

it.effect("runQuery skips the full snapshot until a file changes", () =>
  Effect.gen(function* () {
    const reads = yield* Ref.make(0)
    const storeLayer = Layer.effect(
      IndexStore,
      Effect.gen(function* () {
        const store = yield* IndexStore
        return {
          ...store,
          loadIndexSnapshot: Ref.update(reads, (n) => n + 1).pipe(
            Effect.andThen(store.loadIndexSnapshot),
          ),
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

it.effect("runQuery applies the shared response character budget", () =>
  Effect.gen(function* () {
    const response = yield* runQuery({ query: "test", top: 1, maxCharacters: 20 })

    expect(response.results).toHaveLength(1)
    expect(response.results[0].text).toContain(" [...]")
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
