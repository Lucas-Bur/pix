import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"

import { afterEach, beforeEach, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { vi } from "vitest"

import { parserPackageDirectory } from "../../tests/test-utils/install-parsers.js"
import { ParserNameSchema, PARSERS, type ParserName } from "../domain/parsers.js"
import { ParserStore } from "../domain/ports.js"
import { bindingFile, installationDirectory, loadParser } from "../lib/parsing/load-parser.js"
import { ParserStoreLive } from "./parser-store.js"

const fake = vi.hoisted(() => ({ archive: null as string | null }))
vi.mock(import("../lib/pinned-file.js"), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ensurePinnedFile: async (...args) => {
      if (fake.archive === null) return actual.ensurePinnedFile(...args)
      await copyFile(fake.archive, args[0])
    },
  }
})

let directory: string
const testParsers = process.env.PIX_PARSER_DIR!

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pix-parsers-"))
  vi.stubEnv("PIX_PARSER_DIR", directory)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fake.archive = null
  await rm(directory, { recursive: true, force: true })
})

it.each(ParserNameSchema.literals)("tests %s with the version that users install", (name) => {
  const manifest = join(parserPackageDirectory(name), "package.json")
  expect(JSON.parse(readFileSync(manifest, "utf8"))).toMatchObject({
    version: PARSERS[name].version,
    license: name === "pdf" ? "Apache-2.0" : "MIT",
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
    expect(yield* store.remove("c")).toBe(true)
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
})

/** Pack a dev dependency like npm does and use it as the download. */
const pack = async (name: ParserName) => {
  const source = parserPackageDirectory(name)
  const root = join(directory, "pack")
  await mkdir(dirname(join(root, "package", bindingFile(name))), { recursive: true })
  await copyFile(join(source, "LICENSE"), join(root, "package/LICENSE"))
  await copyFile(join(source, bindingFile(name)), join(root, "package", bindingFile(name)))
  await writeFile(join(root, "package/parser.c"), "int unused;")
  fake.archive = join(directory, `${name}.tgz`)
  execFileSync("tar", ["-czf", fake.archive, "-C", root, "package"])
}

it.effect("keeps the native module and the license of a package", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => pack("go"))
    vi.stubEnv("PIX_PARSER_DIR", join(directory, "parsers"))
    const store = yield* ParserStore
    expect(yield* store.install("go")).toBe(true)
    expect([...(yield* store.usable(["go", "rust"]))]).toEqual(["go"])
    const files = yield* Effect.promise(() => readdir(installationDirectory("go")))
    expect(files.sort()).toEqual(["LICENSE", "prebuilds"])
    expect(yield* store.install("go")).toBe(false)
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("replaces a module that is damaged or missing", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => pack("java"))
    vi.stubEnv("PIX_PARSER_DIR", join(directory, "parsers"))
    const store = yield* ParserStore
    const module = join(installationDirectory("java"), bindingFile("java"))
    yield* Effect.promise(() => mkdir(dirname(module), { recursive: true }))
    yield* Effect.promise(() => writeFile(module, "damaged"))
    expect([...(yield* store.installed)]).toEqual(["java"])
    expect((yield* store.usable(["java"])).size).toBe(0)
    expect(yield* store.install("java")).toBe(true)
    expect((yield* store.usable(["java"])).size).toBe(1)

    yield* Effect.promise(() => rm(module))
    expect((yield* store.usable(["java"])).size).toBe(0)
    expect(yield* store.install("java")).toBe(true)
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("leaves nothing behind when the package has no module for this system", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => pack("go"))
    const parsers = join(directory, "parsers")
    vi.stubEnv("PIX_PARSER_DIR", parsers)
    const error = yield* Effect.flip((yield* ParserStore).install("java"))
    expect(error.message).toContain("Could not install the parser java")
    expect(yield* Effect.promise(() => readdir(parsers))).toEqual([])
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("keeps a loaded parser until the process ends", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => pack("rust"))
    vi.stubEnv("PIX_PARSER_DIR", join(directory, "parsers"))
    const store = yield* ParserStore
    yield* store.install("rust")
    expect(yield* store.remove("rust")).toBe(true)
    expect((yield* store.usable(["rust"])).size).toBe(0)
    expect(loadParser("rust")).not.toBeNull()
  }).pipe(Effect.provide(ParserStoreLive)),
)

it.effect("names the address when a download fails", () =>
  Effect.gen(function* () {
    vi.stubGlobal("fetch", async () => {
      throw new Error("connect ECONNREFUSED")
    })
    const { message } = yield* Effect.flip((yield* ParserStore).install("go"))
    expect(message).toContain("https://registry.npmjs.org/tree-sitter-go/-/tree-sitter-go-")
    expect(message).toContain("proxy")
  }).pipe(Effect.provide(ParserStoreLive)),
)

it("finds parsers in a relative directory", () => {
  vi.stubEnv("PIX_PARSER_DIR", relative(process.cwd(), testParsers))
  expect(loadParser("python")).not.toBeNull()
})
