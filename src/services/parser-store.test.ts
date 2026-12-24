import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, beforeEach, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { vi } from "vitest"

import { ParserNameSchema, PARSERS } from "../domain/parsers.js"
import { ParserStore } from "../domain/ports.js"
import { loadParser } from "../lib/parsing/load-parser.js"
import { ParserStoreLive } from "./parser-store.js"

let directory: string
const testParsers = process.env.PIX_PARSER_DIR!

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pix-parsers-"))
  vi.stubEnv("PIX_PARSER_DIR", directory)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(directory, { recursive: true, force: true })
})

it.each(ParserNameSchema.literals)("tests %s with the version that users install", (name) => {
  const manifest = resolve("node_modules", PARSERS[name].packageName, "package.json")
  expect(JSON.parse(readFileSync(manifest, "utf8"))).toMatchObject({
    version: PARSERS[name].version,
    license: "MIT",
  })
})

it.effect("rejects an archive with another hash and leaves nothing behind", () =>
  Effect.gen(function* () {
    vi.stubGlobal("fetch", async () => new Response("other content"))
    const store = yield* ParserStore
    const error = yield* Effect.flip(store.install("go"))
    expect(error).toMatchObject({ _tag: "ParserError" })
    expect(String(error.cause)).toContain("SHA-256")
    expect((yield* store.installed).size).toBe(0)
    expect(yield* Effect.promise(() => readdir(directory))).toEqual([])
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("names a system without parsers", () =>
  Effect.gen(function* () {
    vi.stubGlobal("process", Object.create(process, { arch: { value: "riscv64" } }))
    const error = yield* Effect.flip((yield* ParserStore).install("go"))
    expect(String(error.cause)).toContain("riscv64")
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("does not download an installed parser and removes all of its versions", () =>
  Effect.gen(function* () {
    vi.stubEnv("PIX_PARSER_DIR", testParsers)
    const store = yield* ParserStore
    expect(yield* store.install("go")).toBe(false)
    expect((yield* store.installed).size).toBe(ParserNameSchema.literals.length)

    vi.stubEnv("PIX_PARSER_DIR", directory)
    yield* Effect.promise(() => mkdir(join(directory, "c-0.1.0")))
    yield* Effect.promise(() => mkdir(join(directory, "cpp-0.1.0")))
    expect(yield* store.remove("c")).toBe(false)
    expect(yield* Effect.promise(() => readdir(directory))).toEqual(["cpp-0.1.0"])
    expect(yield* store.remove("go")).toBe(false)
  }).pipe(Effect.provide(ParserStoreLive)),
)

it("loads a parser only while it is installed", () => {
  expect(loadParser("tsx")).toBeNull()
  vi.stubEnv("PIX_PARSER_DIR", testParsers)
  const parser = loadParser("tsx")
  expect(parser?.parse("<a/>").rootNode.hasError).toBe(false)
  expect(loadParser("tsx")).toBe(parser)
  vi.stubEnv("PIX_PARSER_DIR", directory)
  expect(loadParser("tsx")).toBeNull()
  expect(existsSync(directory)).toBe(true)
})
