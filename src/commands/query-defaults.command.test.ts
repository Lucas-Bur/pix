import { resolve } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"

import {
  expectJsonEntry,
  expectLogEntry,
  indexFixtures,
  indexSeed,
  runCommand,
} from "../../tests/test-utils/command.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ProjectRegistry, ProjectSearch } from "../domain/ports.js"
import { queryDefaultsCommand } from "./query-defaults.js"
import { makeQueryCommand } from "./query.js"

const configure = runCommand(queryDefaultsCommand)
const query = runCommand(makeQueryCommand(Layer.empty))

const setup = (checkout = process.cwd()) => {
  const { ref, layer: displayLayer } = silentDisplay()
  const searches: { root: string; top: number | undefined }[] = []
  const layer = testLayer({
    contents: indexFixtures,
    indexSeed,
    displayLayer,
    projectRegistryLayer: Layer.mock(ProjectRegistry, {
      register: Effect.void,
      checkout: Effect.succeed(checkout),
      resolve: (name) =>
        Effect.succeed(
          (name === "repos/*" ? ["/api", "/ui"] : [`/${name}`]).map((root) => ({
            root,
            directory: "",
          })),
        ),
    }),
    projectSearchLayer: Layer.succeed(ProjectSearch, {
      search: (root, { top }) => {
        searches.push({ root, top })
        return Effect.succeed({
          root,
          dense: { model: "m", identity: "m" },
          indexRefresh: {
            kind: "none",
            processedFiles: 0,
            reusedFiles: 0,
            cacheHits: 0,
            cacheMisses: 0,
          },
          results: [],
          validationErrors: [],
          warnings: [],
        })
      },
    }),
  })
  return { ref, layer, searches }
}

it.effect("queries use the saved roots and options until a flag replaces them", () => {
  const { ref, layer, searches } = setup()
  return Effect.gen(function* () {
    yield* configure(["query", "--root", "work", "--root", "repos/*", "--top", "8"])
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "search 3 project(s)" })

    yield* query(["query", "test"])
    expect(searches.splice(0)).toEqual(["/work", "/api", "/ui"].map((root) => ({ root, top: 8 })))
    yield* query(["query", "test", "--root", "other", "--top", "2"])
    expect(searches.splice(0)).toEqual([{ root: "/other", top: 2 }])
  }).pipe(Effect.provide(layer))
})

it.effect("the defaults can be shown and removed", () => {
  const { ref, layer, searches } = setup()
  return Effect.gen(function* () {
    yield* configure(["query", "--root", "work", "--no-content"])
    yield* configure(["query", "--json"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({ queryDefaults: { roots: ["work"], noContent: true } }),
    )
    yield* configure(["query", "--clear"])
    yield* query(["query", "test", "--json"])
    expect(searches).toEqual([])
    yield* expectJsonEntry(ref, (data) => expect(data).toHaveProperty("root", process.cwd()))
  }).pipe(Effect.provide(layer))
})

it.effect("saved roots outside the checkout work from a linked worktree as well", () => {
  const { ref, layer } = setup()
  return Effect.gen(function* () {
    yield* configure([
      "query",
      "--root",
      ".",
      "--root",
      "../notes",
      "--root",
      "repos/*",
      "--content",
    ])
    yield* configure(["query", "--json"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({
        queryDefaults: { roots: [".", resolve("../notes"), "repos/*"], noContent: false },
      }),
    )
  }).pipe(Effect.provide(layer))
})

it.effect("saved roots next to a nested project stay in the checkout that uses them", () => {
  const { ref, layer } = setup(resolve(".."))
  return Effect.gen(function* () {
    yield* configure(["query", "--root", "../b", "--root", "../../notes"])
    yield* configure(["query", "--json"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({ queryDefaults: { roots: ["../b", resolve("../../notes")] } }),
    )
  }).pipe(Effect.provide(layer))
})
