import { expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"

import { QueryLog } from "../domain/ports.js"
import { logQuery } from "./log-query.js"

it.effect("logs a query that was interrupted", () => {
  const entries: object[] = []
  return Effect.gen(function* () {
    const query = logQuery("mcp", { query: "test" }, Effect.never)
    const fiber = yield* Effect.forkChild(query, { startImmediately: true })
    yield* Fiber.interrupt(fiber)
    expect(entries).toEqual([
      expect.objectContaining({
        client: "mcp",
        request: { query: "test" },
        error: "interrupted",
      }),
    ])
  }).pipe(
    Effect.provide(
      Layer.succeed(QueryLog, {
        append: (entry) => Effect.sync(() => void entries.push(entry)),
      }),
    ),
  )
})
