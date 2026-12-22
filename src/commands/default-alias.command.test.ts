import { join, resolve } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"

import {
  assertCommandError,
  expectJsonEntry,
  expectLogEntry,
  indexFixtures,
  indexSeed,
  runCommand,
} from "../../tests/test-utils/command.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ProjectRegistry, ProjectSearch } from "../domain/ports.js"
import { aliasCommand } from "./alias.js"
import { makeQueryCommand } from "./query.js"

const alias = runCommand(aliasCommand)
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
      checkoutOf: (directory) =>
        Effect.succeed(
          [resolve("nested"), checkout].find((root) =>
            join(directory, "/").startsWith(join(root, "/")),
          ),
        ),
      resolve: (name) =>
        Effect.succeed(
          (name.endsWith("*") ? ["/api", "/ui"] : [`/${name}`]).map((root) => ({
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

it.effect("queries use the options of the default alias until a flag replaces them", () => {
  const { ref, layer, searches } = setup()
  return Effect.gen(function* () {
    yield* alias(["add", "default", "--root", "work", "--root", "repos/*", "--top", "8"])
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "searches 3 project(s)" })

    yield* query(["query", "test"])
    expect(searches.splice(0)).toEqual(["/work", "/api", "/ui"].map((root) => ({ root, top: 8 })))
    yield* query(["query", "test", "--root", "other", "--top", "2"])
    expect(searches.splice(0)).toEqual([{ root: "/other", top: 2 }])
  }).pipe(Effect.provide(layer))
})

it.effect("queries search only the current project again without the default alias", () => {
  const { ref, layer, searches } = setup()
  return Effect.gen(function* () {
    yield* alias(["add", "default", "--root", "work", "--no-content"])
    yield* alias(["remove", "default"])
    yield* query(["query", "test", "--json"])
    expect(searches).toEqual([])
    yield* expectJsonEntry(ref, (data) => expect(data).toHaveProperty("root", process.cwd()))
  }).pipe(Effect.provide(layer))
})

it.effect("saved roots of other repositories are absolute, so they work from a worktree", () => {
  const { ref, layer } = setup(resolve(".."))
  const given = [".", "../b", "name", "../../notes", "nested", "repos/*"]
  const roots = given.flatMap((root) => ["--root", root])
  return Effect.gen(function* () {
    yield* alias(["add", "work", ...roots, "--content"])
    yield* alias(["list", "--json"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual([
        {
          name: "work",
          options: {
            roots: [".", "../b", "name", ...given.slice(3).map((root) => resolve(root))],
            noContent: false,
          },
        },
      ]),
    )
  }).pipe(Effect.provide(layer))
})

it.effect("a query without any search text says so", () => {
  const { ref, layer } = setup()
  return assertCommandError(query(["query"]), ref, "ALIAS_VALIDATION_ERROR").pipe(
    Effect.provide(layer),
  )
})
