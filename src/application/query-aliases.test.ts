import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { indexFixtures } from "../../tests/test-utils/command.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { addAlias, getAliasQuery, listAliases, removeAlias } from "./query-aliases.js"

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

it.effect("getAliasQuery resolves stored options and runtime overrides", () =>
  Effect.gen(function* () {
    yield* addAlias({ name: "docs", query: "find docs", top: 3, groupByFile: false })

    expect(yield* getAliasQuery({ aliasName: "docs", noContent: true })).toEqual({
      query: "find docs",
      top: 3,
      contextLines: undefined,
      ignorePath: undefined,
      onlyPath: undefined,
      maxCharacters: undefined,
      groupByFile: false,
      noContent: true,
    })
    expect((yield* getAliasQuery({ aliasName: "docs", groupByFile: true })).groupByFile).toBe(true)
  }).pipe(Effect.provide(testLayer({ contents: indexFixtures }))),
)
