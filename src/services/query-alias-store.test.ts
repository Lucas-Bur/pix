import { expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { AliasNotFoundError, AliasStoreError, AliasValidationError } from "../domain/errors.js"
import { QueryAliasStore } from "../domain/ports.js"
import { QueryAliasStoreLive } from "./query-alias-store.js"

const aliasLayer = (contents: Record<string, string | null> = {}) =>
  Layer.provideMerge(QueryAliasStoreLive, memoryFsLayer(contents))

it.effect("QueryAliasStore.save writes aliases.json and leaves no temp file", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const fs = yield* FileSystem

    yield* store.save("auth", "find auth handlers", { top: 3 })

    const aliasesContent = yield* fs.readFileString(".pix/aliases.json")
    const aliases = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
      aliasesContent,
    )
    expect(aliases).toEqual({ auth: { query: "find auth handlers", options: { top: 3 } } })
    expect(yield* fs.exists(".pix/aliases.json.tmp")).toBe(false)
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore.list returns empty when aliases.json is missing", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    expect(yield* store.list).toEqual([])
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore.remove deletes an alias from aliases.json", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    yield* store.save("auth", "find auth handlers", {})
    yield* store.remove("auth")
    expect(yield* store.list).toEqual([])
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore.get returns a saved alias", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    yield* store.save("auth", "find auth handlers", { top: 3 })
    const alias = yield* store.get("auth")
    expect(alias.name).toBe("auth")
    expect(alias.query).toBe("find auth handlers")
    expect(alias.options).toEqual({ top: 3 })
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore.get fails with AliasNotFoundError for a missing alias", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const error = yield* store.get("nonexistent").pipe(Effect.catch((err) => Effect.succeed(err)))
    expect(error).toBeInstanceOf(AliasNotFoundError)
    expect((error as AliasNotFoundError).name).toBe("nonexistent")
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore knows no names that every object has", () =>
  Effect.gen(function* () {
    const { get, remove } = yield* QueryAliasStore
    expect(yield* Effect.flip(get("constructor"))).toBeInstanceOf(AliasNotFoundError)
    expect(yield* Effect.flip(remove("constructor"))).toBeInstanceOf(AliasNotFoundError)
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore.save rejects invalid alias names", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const error = yield* store
      .save("bad/name", "query", {})
      .pipe(Effect.catch((err) => Effect.succeed(err)))
    expect(error).toBeInstanceOf(AliasValidationError)
  }).pipe(Effect.provide(aliasLayer())),
)

it.effect("QueryAliasStore fails with AliasStoreError for corrupted aliases.json", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const error = yield* store.list.pipe(Effect.catch((err) => Effect.succeed(err)))
    expect(error).toBeInstanceOf(AliasStoreError)
    expect((error as AliasStoreError).message).toContain("Invalid .pix/aliases.json")
  }).pipe(Effect.provide(aliasLayer({ ".pix/aliases.json": "not valid json" }))),
)

it.effect("QueryAliasStore.list uses the main checkout in a new worktree", () =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    expect(yield* store.list).toEqual([{ name: "main", options: { top: 3 } }])
    yield* store.save("own", undefined, {})
    expect((yield* store.list).map(({ name }) => name)).toEqual(["main", "own"])
    const fs = yield* FileSystem
    expect(yield* fs.readFileString("main/.pix/aliases.json")).not.toContain("own")
    expect(yield* fs.readFileString(".pix/.gitignore")).toBe("*\n")
  }).pipe(
    Effect.provide(
      aliasLayer({
        ".git": `gitdir: ${process.cwd()}/main/.git/worktrees/w\n`,
        "main/.git/worktrees/w/commondir": "../..\n",
        "main/.pix/aliases.json": JSON.stringify({ main: { options: { top: 3 } } }),
      }),
    ),
  ),
)
