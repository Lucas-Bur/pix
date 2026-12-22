import { expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { McpRequestContext } from "effect/ai/McpSchema"
import * as TestClock from "effect/testing/TestClock"

import { Display } from "../domain/ports.js"
import { McpDisplayLive } from "./display.js"
import { withProgress } from "./progress.js"

/** Messages a client receives during a call that indexes for five seconds. */
const messagesFor = (requestMetadata: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const sent: unknown[] = []
    const call = Effect.gen(function* () {
      yield* Effect.sleep("3 seconds")
      yield* (yield* Display).updateInteractive("Embedding")
      yield* Effect.sleep("2 seconds")
      return "done"
    })
    const fiber = yield* withProgress(
      (notification) => Effect.sync(() => sent.push(notification)),
      call,
    ).pipe(
      Effect.provideService(McpRequestContext, {
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        requestMetadata,
      }),
      Effect.forkChild,
    )
    yield* TestClock.adjust("20 seconds")
    expect(yield* Fiber.join(fiber)).toBe("done")
    return sent
  }).pipe(Effect.provide(McpDisplayLive))

it.effect("a long call repeats its latest activity until it ends", () =>
  Effect.gen(function* () {
    expect(yield* messagesFor({ progressToken: "a" })).toEqual([
      { progressToken: "a", progress: 1, message: "Working" },
      { progressToken: "a", progress: 2, message: "Embedding" },
    ])
  }),
)

it.effect("a client that did not ask for progress gets none", () =>
  Effect.gen(function* () {
    expect(yield* messagesFor({})).toEqual([])
  }),
)
