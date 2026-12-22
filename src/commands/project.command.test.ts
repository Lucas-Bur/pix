import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"

import { expectJsonEntry, runCommand } from "../../tests/test-utils/command.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ProjectRegistry } from "../domain/ports.js"
import { makeProjectCommand, projectListCommand, projectNameCommand } from "./project.js"

const run = runCommand(makeProjectCommand([projectListCommand, projectNameCommand]))
const app = { root: "/code/app", name: "app", repository: "/code/app/.git", worktree: false }

it.effect("pix project list returns all projects", () => {
  const { ref, layer } = silentDisplay()
  const registry = Layer.mock(ProjectRegistry, {
    list: Effect.succeed([app]),
    rename: (name) => Effect.succeed({ ...app, name }),
  })
  return Effect.gen(function* () {
    yield* run(["list"])
    yield* expectJsonEntry(ref, (data) => expect(data).toEqual({ projects: [app] }))
  }).pipe(Effect.provide(Layer.merge(testLayer({ displayLayer: layer }), registry)))
})

it.effect("pix project name reports the new name", () => {
  const { ref, layer } = silentDisplay()
  const registry = Layer.mock(ProjectRegistry, {
    rename: (name) => Effect.succeed({ ...app, name }),
  })
  return Effect.gen(function* () {
    yield* run(["name", "backend"])
    yield* expectJsonEntry(ref, (data) => expect(data).toEqual({ ...app, name: "backend" }))
  }).pipe(Effect.provide(Layer.merge(testLayer({ displayLayer: layer }), registry)))
})
