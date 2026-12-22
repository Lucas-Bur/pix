import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, expect, it } from "@effect/vitest"
import { Clock, Effect } from "effect"
import { TestClock } from "effect/testing"

import { EmbeddingCache } from "../domain/ports.js"
import { decodeDense, decodeSparse, encodeDense, encodeSparse } from "../lib/embedding-cache.js"
import { embeddingCacheLayer, type EmbeddingCacheOptions } from "./embedding-cache.js"

const directories: string[] = []
const cacheFile = () => {
  const directory = mkdtempSync(join(tmpdir(), "pix-cache-"))
  directories.push(directory)
  return join(directory, "nested", "embeddings.db")
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Run one step with its own connection, like a separate pix process. */
const withCache = <A, E>(
  filename: string | null,
  use: (cache: EmbeddingCache["Service"]) => Effect.Effect<A, E>,
  options?: Omit<EmbeddingCacheOptions, "filename">,
) =>
  Effect.flatMap(EmbeddingCache, use).pipe(
    Effect.provide(embeddingCacheLayer(filename, options)),
    Effect.scoped,
  )

const bytes = (...values: number[]) => new Uint8Array(values)

it("encodes vectors without loss and rejects impossible lengths", () => {
  const dense = new Float32Array([0.1, -2.5, 3])
  expect(decodeDense(encodeDense(dense), 3)).toEqual(dense)
  expect(decodeDense(encodeDense(dense.subarray(1)), 2)).toEqual(dense.slice(1))
  expect(decodeDense(encodeDense(dense), 4)).toBeNull()

  const sparse = { terms: [{ tokenId: 30_521, weight: Math.log1p(0.3) }] }
  expect(decodeSparse(encodeSparse(sparse))).toEqual(sparse)
  expect(decodeSparse(encodeSparse({ terms: [] }))).toEqual({ terms: [] })
  expect(decodeSparse(bytes(1, 2, 3))).toBeNull()
})

it.effect("shares entries between connections and clears them for all", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    expect(yield* withCache(file, (cache) => cache.clear)).toBe(false)
    yield* withCache(file, (cache) =>
      cache.save([
        ["a", bytes(1, 2)],
        ["b", bytes(3)],
      ]),
    )
    yield* withCache(file, (cache) => cache.save([["a", bytes(9)]]))

    const found = yield* withCache(file, (cache) => cache.load(["a", "missing"]))
    expect([...found].map(([key, value]) => [key, [...value]])).toEqual([["a", [1, 2]]])

    expect(yield* withCache(file, (cache) => cache.clear)).toBe(true)
    expect((yield* withCache(file, (cache) => cache.load(["a", "b"]))).size).toBe(0)
  }),
)

it.effect("does not create a file before the first access", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    yield* withCache(file, () => Effect.void)
    expect(existsSync(file)).toBe(false)
  }),
)

it.effect.skipIf(process.platform === "win32")("keeps the file private to the user", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    yield* withCache(file, (cache) => cache.save([["a", bytes(1)]]))
    expect(statSync(file).mode & 0o777).toBe(0o600)
  }),
)

it.effect("removes the least recently used entries above the size limit", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    const entries = (from: number) =>
      Array.from({ length: 50 }, (_, index) => [`${from + index}`, new Uint8Array(4096)] as const)
    yield* withCache(file, (cache) => cache.save(entries(0)))
    yield* TestClock.adjust("2 days")
    yield* withCache(file, (cache) => cache.load(["0"]))
    yield* withCache(file, (cache) => cache.save(entries(100)), { maxBytes: 100_000 })

    const kept = yield* withCache(file, (cache) =>
      cache.load([...entries(0), ...entries(100)].map(([key]) => key)),
    )
    expect(kept.has("0")).toBe(true)
    expect(kept.has("1")).toBe(false)
    expect(kept.has("149")).toBe(true)
    expect(kept.size).toBe(79)
  }),
)

it.effect("replaces a damaged file", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    yield* withCache(file, (cache) => cache.save([["a", bytes(1)]]))
    writeFileSync(file, "this is not a database ".repeat(500))
    yield* withCache(file, (cache) => cache.save([["b", bytes(2)]]))
    expect((yield* withCache(file, (cache) => cache.load(["a", "b"]))).size).toBe(1)
  }),
)

it.effect("behaves like an empty cache when it is off or cannot be opened", () =>
  Effect.gen(function* () {
    const blocked = join(cacheFile(), "..", "..", "file")
    writeFileSync(blocked, "")
    for (const file of [null, join(blocked, "embeddings.db")]) {
      yield* withCache(file, (cache) => cache.save([["a", bytes(1)]]))
      expect((yield* withCache(file, (cache) => cache.load(["a"]))).size).toBe(0)
    }
  }),
)

it.live("reads while another process writes and skips saving after a short wait", () =>
  Effect.gen(function* () {
    const file = cacheFile()
    yield* withCache(file, (cache) => cache.save([["a", bytes(1)]]))
    const other = new DatabaseSync(file)
    other.exec("BEGIN IMMEDIATE")
    const start = yield* Clock.currentTimeMillis
    const found = yield* withCache(file, (cache) =>
      Effect.andThen(cache.save([["b", bytes(2)]]), cache.load(["a", "b"])),
    )
    expect((yield* Clock.currentTimeMillis) - start).toBeLessThan(4000)
    expect([...found.keys()]).toEqual(["a"])
    other.exec("ROLLBACK")
    other.close()
  }),
)
