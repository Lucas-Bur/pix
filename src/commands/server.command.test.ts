import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"

import { expectJsonEntry, runCommand } from "../../tests/test-utils/command.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import type { ModelServerStatus } from "../domain/model-server.js"
import { ModelServer } from "../domain/ports.js"
import { serverCommand } from "./server.js"

const run = runCommand(serverCommand)
const setup = (status: ModelServerStatus | null) => {
  const { ref, layer } = silentDisplay()
  const server = Layer.succeed(ModelServer, {
    status: Effect.succeed(status),
    stop: Effect.succeed(status),
    run: Effect.void,
  })
  return { ref, layer: Layer.merge(testLayer({ displayLayer: layer }), server) }
}
const busy = { pid: 7, models: [{ model: "f2llm-v2-80m", useCpu: false, clients: 1 }] }

it.effect("pix server stop warns when a pix process still used a model", () => {
  const { ref, layer } = setup(busy)
  return Effect.gen(function* () {
    yield* run(["stop"])
    yield* expectJsonEntry(ref, (data) => expect(data).toEqual({ running: false, ...busy }))
    expect(yield* Ref.get(ref)).toContainEqual(expect.objectContaining({ severity: "warn" }))
  }).pipe(Effect.provide(layer))
})

it.effect("pix server status reports a running and a missing server", () => {
  const running = setup(busy)
  const missing = setup(null)
  return Effect.gen(function* () {
    yield* run(["status"]).pipe(Effect.provide(running.layer))
    yield* expectJsonEntry(running.ref, (data) => expect(data).toEqual({ running: true, ...busy }))
    yield* run(["status"]).pipe(Effect.provide(missing.layer))
    yield* expectJsonEntry(missing.ref, (data) => expect(data).toEqual({ running: false }))
  })
})
