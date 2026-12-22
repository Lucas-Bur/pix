import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"

import { runCommand } from "../../tests/test-utils/command.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { BenchProject } from "../application/bench-project.js"
import type { BenchOptions, BenchResult } from "../domain/bench.js"
import { benchCommand } from "./bench.js"

const run = runCommand(benchCommand)
const channel = { measurements: [], batchSize: 4 }
const result: BenchResult = { dense: channel, sparse: channel }

const setup = () => {
  const display = silentDisplay()
  const calls: { options?: BenchOptions; applied?: BenchResult } = {}
  const layer = Layer.succeed(BenchProject, {
    bench: (options) => Effect.sync(() => ((calls.options = options), result)),
    applyResult: (applied) => Effect.sync(() => void (calls.applied = applied)),
  })
  return { calls, ref: display.ref, layer: Layer.mergeAll(display.layer, layer, memoryFsLayer({})) }
}

it.effect("measures the default batch sizes without saving", () => {
  const { calls, ref, layer } = setup()
  return Effect.gen(function* () {
    yield* run(["bench"])
    expect(calls).toEqual({
      options: {
        warmup: 2,
        measureBatches: 10,
        batchSizes: [1, 4, 8, 16],
        sparseBatchSizes: [1, 2, 4, 8],
        timeout: 60,
      },
    })
    expect(yield* Ref.get(ref)).toContainEqual({ _tag: "json", data: result })
  }).pipe(Effect.provide(layer))
})

it.effect("accepts repeated batch sizes and saves the result with --apply", () => {
  const { calls, layer } = setup()
  return Effect.gen(function* () {
    yield* run([
      "bench",
      "--batch-size",
      "2",
      "--batch-size",
      "3",
      "--sparse-batch-size",
      "5",
      "--apply",
    ])
    expect(calls.options).toMatchObject({ batchSizes: [2, 3], sparseBatchSizes: [5] })
    expect(calls.applied).toBe(result)
  }).pipe(Effect.provide(layer))
})

it.effect.each<[string, string]>([
  ["--warmup", "-1"],
  ["--measure-batches", "0"],
  ["--batch-size", "0"],
  ["--sparse-batch-size", "0"],
  ["--timeout", "0"],
])("rejects %s %s", ([flag, value]) => {
  const { calls, layer } = setup()
  return Effect.gen(function* () {
    expect((yield* Effect.exit(run(["bench", flag, value])))._tag).toBe("Failure")
    expect(calls.options).toBeUndefined()
  }).pipe(Effect.provide(layer))
})
