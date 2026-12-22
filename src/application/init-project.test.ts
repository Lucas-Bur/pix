import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import { ConfigStore } from "../domain/ports.js"
import { InitProject } from "./init-project.js"

it.effect("writes the defaults for a project without a config", () =>
  Effect.gen(function* () {
    const { init } = yield* InitProject
    expect(yield* init).toEqual({ success: true, config: DEFAULT_CONFIG, created: true })
    expect(yield* (yield* ConfigStore).configExists).toBe(true)
  }).pipe(Effect.provide(testLayer({}))),
)

it.effect("keeps an existing config", () =>
  Effect.gen(function* () {
    const { created, config } = yield* (yield* InitProject).init
    expect(created).toBe(false)
    expect(config.overlapLines).toBe(3)
  }).pipe(
    Effect.provide(
      testLayer({ contents: { ".pix/config.json": makeConfigJson({ overlapLines: 3 }) } }),
    ),
  ),
)
