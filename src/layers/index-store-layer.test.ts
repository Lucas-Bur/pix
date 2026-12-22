import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, parse } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { ensureConfig } from "../application/ensure-config.js"
import { ConfigStore, IndexStore } from "../domain/ports.js"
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
