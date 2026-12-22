import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { indexFixtures } from "../../tests/test-utils/command.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ConfigStore, QueryAliasStore } from "../domain/ports.js"
import { addAlias } from "./query-aliases.js"
import { planQuery } from "./run-query.js"

it.effect("addAlias persists an alias in an initialized pix project", () =>
  Effect.gen(function* () {
    const added = yield* addAlias({
      name: "architecture",
      query: "hexagonal ports",
      top: 3,
    })
    const aliases = yield* (yield* QueryAliasStore).list

    expect(added).toEqual({
      name: "architecture",
      query: "hexagonal ports",
      options: { top: 3 },
    })
    expect(aliases).toEqual([added])
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("planQuery resolves stored options and runtime overrides", () =>
  Effect.gen(function* () {
    yield* addAlias({ name: "docs", query: "find docs", top: 3, groupByFile: false })

    expect((yield* planQuery({ alias: "docs", noContent: true })).request).toEqual({
      query: "find docs",
      top: 3,
      contextLines: undefined,
      ignorePath: undefined,
      onlyPath: undefined,
      maxCharacters: undefined,
      groupByFile: false,
      noContent: true,
    })
    expect((yield* planQuery({ alias: "docs", groupByFile: true })).request.groupByFile).toBe(true)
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
    expect((yield* planQuery({ alias: "full" })).request).toMatchObject(options)
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)

it.effect("aliases and defaults with the removed profile option stay readable", () =>
  Effect.gen(function* () {
    expect((yield* planQuery({ alias: "old" })).request).toEqual({ query: "a", top: 3 })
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

it.effect("planQuery prefers overrides, then the alias, then the project defaults", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    yield* store.writeConfig({
      ...(yield* store.readConfig),
      queryDefaults: { roots: [".", "repos/*"], top: 9, noContent: true },
    })
    yield* addAlias({ name: "plain", query: "a" })
    yield* addAlias({ name: "api", query: "b", roots: ["api"], top: 3 })
    const base = process.cwd()

    const plain = yield* planQuery({ alias: "plain" })
    expect(plain).toMatchObject({
      request: { query: "a", roots: [".", "repos/*"], top: 9, noContent: true },
      base,
    })
    const api = yield* planQuery({ alias: "api", noContent: false })
    expect(api).toMatchObject({ request: { roots: ["api"], top: 3, noContent: false }, base })
    const text = yield* planQuery({ alias: "api", query: "c" })
    expect(text.request).toMatchObject({ query: "c", roots: ["api"] })
    // Roots of the caller are relative to the start directory instead.
    const other = yield* planQuery({ alias: "api", roots: ["ui"] })
    expect(other.request.roots).toEqual(["ui"])
    expect(other.base).toBeUndefined()
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)
