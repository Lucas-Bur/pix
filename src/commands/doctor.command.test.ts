import { expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"
import { vi } from "vitest"

import { expectJsonEntry, expectLogEntry, runCommand } from "../../tests/test-utils/command.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { CheckSetup } from "../application/check-setup.js"
import { JsonDisplayLive } from "../display/json-display.js"
import type { SetupCheck } from "../domain/setup.js"
import { doctorCommand } from "./doctor.js"

const run = runCommand(doctorCommand)
const fine: SetupCheck = { id: "settings", state: "ok", message: "fine" }
const slow: SetupCheck = { id: "parsers", state: "warning", message: "slow", next: "do this" }
const broken: SetupCheck = { id: "index", state: "problem", message: "broken", next: "do that" }
const checksLayer = (checks: readonly SetupCheck[]) =>
  Layer.succeed(CheckSetup, { check: Effect.succeed(checks) })

it.effect("prints each check with its state and next step, and succeeds with warnings", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    yield* run(["doctor"])
    yield* expectLogEntry(ref, { severity: "success", messageIncludes: "ok · Settings: fine" })
    yield* expectLogEntry(ref, {
      severity: "warn",
      messageIncludes: "warning · Parsers: slow\nNext: do this",
    })
    yield* expectLogEntry(ref, { severity: "success", messageIncludes: "Problems: 0, warnings: 1" })
  }).pipe(Effect.provide(Layer.mergeAll(layer, checksLayer([fine, slow]), memoryFsLayer())))
})

it.effect("fails with one JSON value when there is a problem", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    expect(Exit.isFailure(yield* Effect.exit(run(["doctor", "--json"])))).toBe(true)
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toMatchObject({ ok: false, root: process.cwd(), checks: [fine, broken] }),
    )
    const entries = yield* Ref.get(ref)
    expect(entries.filter(({ _tag }) => _tag === "json")).toHaveLength(1)
    yield* expectLogEntry(ref, { severity: "error", messageIncludes: "problem · Index: broken" })
  }).pipe(Effect.provide(Layer.mergeAll(layer, checksLayer([fine, broken]), memoryFsLayer())))
})

it.effect("writes no event log", () =>
  Effect.gen(function* () {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true)
    yield* run(["doctor", "--json"]).pipe(Effect.ensuring(Effect.sync(() => write.mockRestore())))
    expect(yield* (yield* FileSystem).readDirectory(".pix")).toEqual(["config.json"])
  }).pipe(
    Effect.provide(
      Layer.merge(JsonDisplayLive, checksLayer([fine])).pipe(
        Layer.provideMerge(memoryFsLayer({ ".pix/config.json": "{}" })),
      ),
    ),
  ),
)
