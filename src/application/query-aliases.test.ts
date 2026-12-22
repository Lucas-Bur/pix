import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { indexFixtures } from "../../tests/test-utils/command.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ConfigStore } from "../domain/ports.js"
import { addAlias, planAlias, listAliases, removeAlias } from "./query-aliases.js"

it.effect("addAlias persists an alias in an initialized pix project", () =>
  Effect.gen(function* () {
    const added = yield* addAlias({
      name: "architecture",
      query: "hexagonal ports",
      top: 3,
    })
    const aliases = yield* listAliases

    expect(added).toEqual({
      name: "architecture",
      query: "hexagonal ports",
      options: { top: 3 },
    })
    expect(aliases).toEqual([added])
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("removeAlias deletes an existing alias", () =>
  Effect.gen(function* () {
    yield* addAlias({ name: "docs", query: "find docs" })

    expect(yield* removeAlias({ name: "docs" })).toEqual({ removed: "docs" })
    expect(yield* listAliases).toEqual([])
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("planAlias resolves stored options and runtime overrides", () =>
  Effect.gen(function* () {
    yield* addAlias({ name: "docs", query: "find docs", top: 3, groupByFile: false })

    expect((yield* planAlias({ aliasName: "docs", noContent: true })).request).toEqual({
      query: "find docs",
      top: 3,
      contextLines: undefined,
      ignorePath: undefined,
      onlyPath: undefined,
      maxCharacters: undefined,
      groupByFile: false,
      noContent: true,
    })
    expect((yield* planAlias({ aliasName: "docs", groupByFile: true })).request.groupByFile).toBe(
      true,
    )
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("an alias keeps switches that match the built-in behaviour", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    yield* store.writeConfig({
      ...(yield* store.readConfig),
      queryDefaults: { groupByFile: false, noContent: true },
    })
    const options = { groupByFile: true, noContent: false }
    expect((yield* addAlias({ name: "full", query: "a", ...options })).options).toEqual(options)
    expect((yield* planAlias({ aliasName: "full" })).request).toMatchObject(options)
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("aliases and defaults with the removed profile option stay readable", () =>
  Effect.gen(function* () {
    expect((yield* planAlias({ aliasName: "old" })).request).toEqual({ query: "a", top: 3 })
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": JSON.stringify({ queryDefaults: { profile: "balanced", top: 3 } }),
          ".pix/aliases.json": JSON.stringify({
            old: { queryText: "a", options: { profile: "code-navigation" } },
          }),
        },
      }),
    ),
  ),
)

it.effect("planAlias prefers overrides, then the alias, then the project defaults", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    yield* store.writeConfig({
      ...(yield* store.readConfig),
      queryDefaults: { roots: [".", "repos/*"], top: 9, noContent: true },
    })
    yield* addAlias({ name: "plain", query: "a" })
    yield* addAlias({ name: "api", query: "b", roots: ["api"], top: 3 })
    const base = process.cwd()

    const plain = yield* planAlias({ aliasName: "plain" })
    expect(plain).toMatchObject({
      request: { query: "a", roots: [".", "repos/*"], top: 9, noContent: true },
      base,
    })
    const api = yield* planAlias({ aliasName: "api", noContent: false })
    expect(api).toMatchObject({ request: { roots: ["api"], top: 3, noContent: false }, base })
    const text = yield* planAlias({ aliasName: "api", query: "c" })
    expect(text.request).toMatchObject({ query: "c", roots: ["api"] })
    // Roots of the caller are relative to the start directory instead.
    const other = yield* planAlias({ aliasName: "api", roots: ["ui"] })
    expect(other.request.roots).toEqual(["ui"])
    expect(other.base).toBeUndefined()
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)
