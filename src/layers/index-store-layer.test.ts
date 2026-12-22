import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, parse } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { ensureConfig } from "../application/ensure-config.js"
import { ConfigStore, IndexStore, QueryAliasStore } from "../domain/ports.js"
import { AliasLayer } from "./alias-layer.js"
import { ExistingIndexStoreLayer, IndexStoreLayer } from "./index-store-layer.js"

const emptyDirectory = Effect.acquireRelease(
  Effect.sync(() => {
    const previous = process.cwd()
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "pix-store-")))
    process.chdir(directory)
    return { previous, directory }
  }),
  ({ previous, directory }) =>
    Effect.sync(() => {
      process.chdir(previous)
      rmSync(directory, { recursive: true, force: true })
    }),
)

const chunkCount = Effect.gen(function* () {
  return (yield* (yield* IndexStore).getStatus).chunks
})

it.effect("reading an index leaves a directory without one unchanged", () =>
  Effect.gen(function* () {
    const { directory } = yield* emptyDirectory
    expect(yield* chunkCount.pipe(Effect.provide(ExistingIndexStoreLayer))).toBe(0)
    const aliases = Effect.flatMap(QueryAliasStore, ({ list }) => list)
    expect(yield* aliases.pipe(Effect.provide(AliasLayer))).toEqual([])
    expect(existsSync(join(directory, ".pix"))).toBe(false)

    expect(yield* chunkCount.pipe(Effect.provide(IndexStoreLayer))).toBe(0)
    expect(existsSync(join(directory, ".pix", "index.db"))).toBe(true)
    expect(readFileSync(join(directory, ".pix", ".gitignore"), "utf8")).toBe("*\n")
  }).pipe(Effect.scoped),
)

it.effect("a server that starts in the root directory works but does not index it", () =>
  Effect.gen(function* () {
    const { directory } = yield* emptyDirectory
    const { root } = parse(directory)
    process.chdir(root)
    yield* Effect.gen(function* () {
      expect(yield* chunkCount).toBe(0)
      const error = yield* Effect.flip(ensureConfig(yield* ConfigStore))
      expect(error.message).toContain(`${root} is not a project`)
    }).pipe(Effect.provide(IndexStoreLayer))
    expect(existsSync(join(root, ".pix"))).toBe(false)
  }).pipe(Effect.scoped),
)

it.effect("a damaged index names its file and how to continue", () =>
  Effect.gen(function* () {
    const { directory } = yield* emptyDirectory
    mkdirSync(join(directory, ".pix"))
    writeFileSync(join(directory, ".pix", "index.db"), "garbage")
    const error = yield* Effect.flip(chunkCount.pipe(Effect.provide(IndexStoreLayer)))
    expect(error).toMatchObject({ _tag: "StoreError" })
    expect(error.message).toContain("file is not a database. If the file is damaged, delete it")
  }).pipe(Effect.scoped),
)
