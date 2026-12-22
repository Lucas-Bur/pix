import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { InferenceError, ModelLoadError } from "../domain/errors.js"
import { makeRestartable } from "./restartable.js"

const crashed = new InferenceError({ message: "connection refused" })

/** Numbered servers that record when they stop. */
const servers = Effect.gen(function* () {
  let started = 0
  const stopped: number[] = []
  const restartable = yield* makeRestartable(
    Effect.acquireRelease(
      Effect.sync(() => ++started),
      (server) => Effect.sync(() => stopped.push(server)),
    ),
  )
  return { ...restartable, stopped }
})

it.effect("parallel calls replace a crashed server once and repeat", () =>
  Effect.gen(function* () {
    const { use, stopped } = yield* servers
    const call = use((server) => (server === 1 ? Effect.fail(crashed) : Effect.succeed(server)))
    expect(yield* Effect.all([call, call, call], { concurrency: 3 })).toEqual([2, 2, 2])
    expect(stopped).toEqual([1])
  }).pipe(Effect.scoped),
)

it.effect("a call that also fails on the new server reports its error", () =>
  Effect.gen(function* () {
    const { use, stopped } = yield* servers
    expect(yield* Effect.flip(use(() => Effect.fail(crashed)))).toBe(crashed)
    expect(stopped).toEqual([1])
  }).pipe(Effect.scoped),
)

it.effect("a failed start is tried again by the next call", () =>
  Effect.gen(function* () {
    let attempts = 0
    const { get } = yield* makeRestartable(
      Effect.suspend(() =>
        ++attempts === 1
          ? Effect.fail(new ModelLoadError({ model: "test", message: "offline" }))
          : Effect.succeed("ready"),
      ),
    )
    expect((yield* Effect.flip(get)).message).toBe("offline")
    expect(yield* get).toBe("ready")
  }).pipe(Effect.scoped),
)
