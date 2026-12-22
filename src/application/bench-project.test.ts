import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { TestClock } from "effect/testing"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { InferenceError } from "../domain/errors.js"
import { ConfigStore, Embedder, Scanner, SparseEmbedder } from "../domain/ports.js"
import { SPARSE_CONTRACT } from "../domain/sparse.js"
import { BenchProject } from "./bench-project.js"

const options = {
  warmup: 1,
  measureBatches: 2,
  batchSizes: [1, 2, 4],
  sparseBatchSizes: [1, 2],
  timeout: 60,
}
const limits = { model: "test", maxInputTokens: 512 }

/** Dense batches of `slow` texts or fewer take a second, larger ones two. Sparse always one. */
const makeLayer = (batchError?: number, files = ["a.ts"]) => {
  const dense: number[] = []
  const { ref, layer: displayLayer } = silentDisplay()
  const layer = testLayer({
    displayLayer,
    contents: {
      ".pix/config.json": makeConfigJson({ skipExtensions: [".md"] }),
      "a.ts": "export const a = 1\n",
      "b.md": "# Skipped\n",
    },
    scannerLayer: Layer.succeed(Scanner, {
      scanFiles: () =>
        Effect.succeed({
          files: files.map((path) => ({ path, mtimeMs: 0, size: 1 })),
          skipped: [],
          excludedRepositories: [],
        }),
    }),
    embedderLayer: Layer.mock(Embedder, {
      limits,
      countTokens: () => Effect.succeed(1),
      batch: (texts) =>
        Effect.gen(function* () {
          dense.push(texts.length)
          if (texts.length === batchError)
            return yield* new InferenceError({ message: "out of memory" })
          yield* Effect.sleep(texts.length <= 2 ? "1 second" : "3 seconds")
          return []
        }),
    }),
    sparseEmbedderLayer: Layer.mock(SparseEmbedder, {
      contract: SPARSE_CONTRACT,
      limits,
      countTokens: () => Effect.succeed(1),
      batch: () => Effect.as(Effect.sleep("1 second"), []),
    }),
  })
  return { dense, ref, layer }
}

const bench = (overrides: Partial<typeof options> = {}) =>
  Effect.gen(function* () {
    const { bench: run } = yield* BenchProject
    // Parsing the files takes real time, so the test clock moves on until the result is there.
    const passTime = Effect.forever(
      Effect.andThen(
        Effect.promise(() => new Promise((resolve) => setImmediate(resolve))),
        TestClock.adjust("1 second"),
      ),
    )
    return yield* Effect.raceFirst(run({ ...options, ...overrides }), passTime)
  })

it.effect("recommends the batch size with the most chunks per second", () => {
  const { dense, layer } = makeLayer()
  return Effect.gen(function* () {
    const result = yield* bench()
    expect(result.dense.measurements).toEqual([
      { batchSize: 1, chunksPerSecond: 1, batchMs: 1000, error: null },
      { batchSize: 2, chunksPerSecond: 2, batchMs: 1000, error: null },
      { batchSize: 4, chunksPerSecond: 4 / 3, batchMs: 3000, error: null },
    ])
    expect(result.dense.batchSize).toBe(2)
    expect(result.sparse.batchSize).toBe(2)
    // One warmup batch and two measured ones, although the project has a single chunk.
    expect(dense).toEqual([1, 1, 1, 2, 2, 2, 4, 4, 4])
  }).pipe(Effect.provide(layer))
})

it.effect("keeps measuring after a failed or slow batch size", () => {
  const { layer } = makeLayer(2)
  return Effect.gen(function* () {
    const { dense } = yield* bench({ timeout: 5 })
    expect(dense.measurements.map(({ error }) => error === null)).toEqual([true, false, false])
    expect(dense.measurements[1]!.error).toBe("out of memory")
    expect(dense.batchSize).toBe(1)
  }).pipe(Effect.provide(layer))
})

it.effect("reports a project without indexed files", () => {
  const { dense, ref, layer } = makeLayer(undefined, ["b.md"])
  return Effect.gen(function* () {
    expect((yield* bench()).dense).toEqual({ measurements: [], batchSize: null })
    expect(dense).toEqual([])
    expect(yield* Ref.get(ref)).toContainEqual({
      _tag: "log",
      message: "Found no files to measure",
      severity: "warn",
    })
  }).pipe(Effect.provide(layer))
})

it.effect("saves the fastest batch sizes and keeps the others", () => {
  const { layer } = makeLayer()
  return Effect.gen(function* () {
    const store = yield* ConfigStore
    const before = yield* store.readConfig
    yield* (yield* BenchProject).applyResult({
      dense: { measurements: [], batchSize: 16 },
      sparse: { measurements: [], batchSize: null },
    })
    expect(yield* store.readConfig).toEqual({
      ...before,
      embedder: { ...before.embedder, batchSize: 16 },
    })
  }).pipe(Effect.provide(layer))
})
