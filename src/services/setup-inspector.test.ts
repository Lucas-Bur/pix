import { readFileSync, writeFileSync } from "node:fs"
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { NodeServices } from "@effect/platform-node"
import { afterEach, beforeEach, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Option } from "effect"
import { TestClock } from "effect/testing"
import { vi } from "vitest"

import { indexSeed } from "../../tests/test-utils/command.js"
import { TEST_CONFIG_JSON, TEST_INDEX_CONTRACT } from "../../tests/test-utils/fixtures.js"
import { IndexStore, SetupInspector } from "../domain/ports.js"
import { SPARSE_DOCUMENT_MODEL } from "../domain/sparse.js"
import { bindingPath } from "../lib/parsing/load-parser.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
import { SetupInspectorLive } from "./setup-inspector.js"
import { SqliteIndexStoreLive } from "./sqlite-index-store.js"

const fake = vi.hoisted(() => ({
  missingExtension: false,
  /** Called before each look at the size and time of a database. */
  beforeStat: (_path: string): void => {},
}))
vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal()
  const statSync = (path: string, options: object) => {
    fake.beforeStat(path)
    return actual.statSync(path, options)
  }
  return { ...actual, statSync: statSync as typeof actual.statSync }
})
vi.mock(import("./sqlite-index-store/client.js"), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    getVectorExtensionPath: () => {
      if (fake.missingExtension) throw new Error("no package for this system")
      return actual.getVectorExtensionPath()
    },
  }
})

let directory: string
let project: string
const previous = process.cwd()
const testParsers = process.env.PIX_PARSER_DIR!

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "pix-doctor-")))
  project = join(directory, "project")
  await mkdir(project)
  process.chdir(project)
  vi.stubEnv("PATH", "")
  vi.stubEnv("PIX_MODEL_DIR", join(directory, "models"))
  vi.stubEnv("PIX_EMBEDDING_CACHE", join(directory, "cache/embeddings.db"))
  vi.stubEnv("PIX_QUERY_LOG", join(directory, "queries"))
  vi.stubEnv("XDG_CACHE_HOME", directory)
  vi.stubEnv("LOCALAPPDATA", directory)
})
afterEach(async () => {
  fake.beforeStat = () => {}
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  process.chdir(previous)
  await rm(directory, { recursive: true, force: true })
})

const inspect = <A, E>(use: (inspector: SetupInspector["Service"]) => Effect.Effect<A, E>) =>
  Effect.flatMap(SetupInspector, use).pipe(Effect.provide(SetupInspectorLive))

const promise = <A>(run: () => Promise<A>) => Effect.promise(run)

const createIndex = Effect.gen(function* () {
  yield* promise(() => mkdir(".pix", { recursive: true }))
  yield* promise(() => writeFile(".pix/config.json", TEST_CONFIG_JSON))
  yield* (yield* IndexStore).persistIndex({
    ...TEST_INDEX_CONTRACT,
    chunks: indexSeed.chunks.map(([chunk, embedding]) => [chunk, embedding, { terms: [] }]),
    bm25Index: indexSeed.bm25Index,
    identifierIndex: { exact: {}, split: {} },
    fileVectors: [],
    documentTexts: [],
    importNames: buildImportNameIndex([]),
    files: [],
    sparseIdf: [],
  })
}).pipe(Effect.provide(SqliteIndexStoreLive.pipe(Layer.provide(NodeServices.layer))), Effect.scoped)

const change = (file: string, sql: string) => {
  const database = new DatabaseSync(file)
  database.exec(sql)
  database.close()
}

/** Permissions do not limit the administrator, and Windows has other ones. */
const hasPermissions = process.platform !== "win32" && process.getuid?.() !== 0

it.effect("loads the native modules of the installation", () =>
  Effect.gen(function* () {
    const runtime = yield* inspect((inspector) => inspector.runtime)
    expect(runtime).toEqual({
      node: process.versions.node,
      minimumNode: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      failures: [],
    })
  }),
)

it.effect("names the native modules that do not load", () =>
  Effect.gen(function* () {
    const failures = Effect.map(
      inspect((inspector) => inspector.runtime),
      (runtime) => runtime.failures,
    )
    fake.missingExtension = true
    expect(yield* failures).toEqual(["sqlite-vector: no package for this system"])
    fake.missingExtension = false
    vi.stubGlobal("process", Object.create(process, { execPath: { value: "/missing/node" } }))
    expect(yield* failures).toEqual([
      expect.stringMatching(/^tree-sitter: .*ENOENT/),
      expect.stringMatching(/^sqlite-vector: .*ENOENT/),
    ])
  }),
)

it.effect("survives damaged parsers and tells them from missing and working ones", () =>
  Effect.gen(function* () {
    const install = (name: "go" | "rust" | "python") =>
      promise(async () => {
        vi.stubEnv("PIX_PARSER_DIR", testParsers)
        const source = bindingPath(name)
        vi.stubEnv("PIX_PARSER_DIR", join(directory, "parsers"))
        await mkdir(dirname(bindingPath(name)), { recursive: true })
        await cp(source, bindingPath(name))
        return bindingPath(name)
      })
    yield* install("go")
    const python = yield* install("python")
    yield* promise(() => writeFile(python, ""))
    const states = yield* inspect((inspector) => inspector.parsers(["go", "python", "java"]))
    expect(Object.fromEntries(states)).toEqual({ go: "usable", python: "broken", java: "missing" })

    // Loading half of a native module ends the process on Linux. Other systems report an error.
    const rust = yield* install("rust")
    yield* promise(() => truncate(rust, 100_000))
    const damaged = yield* inspect((inspector) => inspector.parsers(["rust"]))
    expect(damaged.get("rust")).toBe(process.platform === "linux" ? "crashing" : "broken")
  }),
)

it.live("tells a working PDF parser from a missing, damaged, and crashing one", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.pdfParser)
    expect(yield* inspected).toEqual({ state: "usable" })
    const installed = dirname(bindingPath("pdf"))

    vi.stubEnv("PIX_PARSER_DIR", join(directory, "parsers"))
    expect(yield* inspected).toEqual({ state: "missing" })

    const copy = dirname(bindingPath("pdf"))
    yield* promise(() => cp(installed, copy, { recursive: true }))
    const library = (yield* promise(() => readdir(copy))).find((name) => name.includes("pdfium"))!
    yield* promise(() => writeFile(join(copy, library), "damaged"))
    expect(yield* inspected).toMatchObject({ state: "broken" })

    yield* promise(() => rm(copy, { recursive: true }))
    yield* promise(() => mkdir(bindingPath("pdf"), { recursive: true }))
    const module = join(bindingPath("pdf"), "index.js")
    yield* promise(() => writeFile(module, "process.abort()"))
    expect(yield* inspected).toMatchObject({
      state: "broken",
      reason: expect.stringContaining("crashed"),
    })
  }),
)

it.effect("starts llama-server only to read its version", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return
    const inspected = inspect((inspector) => inspector.llamaServer)
    expect(yield* inspected).toEqual(Option.none())

    const path = join(directory, "llama-server")
    vi.stubEnv("PATH", directory)
    const installScript = (body: string) =>
      promise(() => writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 }))
    yield* installScript('test "$*" = --version && echo "version: 1 (abc)" >&2')
    expect(yield* inspected).toEqual(Option.some({ path, isPortable: false, version: "1 (abc)" }))
    yield* installScript("exit 0")
    expect(yield* inspected).toEqual(Option.some({ path, isPortable: false }))
    yield* installScript('echo "libgomp.so.1 is missing" >&2; exit 127')
    expect(yield* inspected).toEqual(
      Option.some({ path, isPortable: false, failure: "libgomp.so.1 is missing" }),
    )
    yield* installScript("exit 3")
    expect(Option.getOrThrow(yield* inspected).failure).toBe("it ends with code 3")
    yield* installScript("kill -9 $$")
    expect(Option.getOrThrow(yield* inspected).failure).toBe("it ends with SIGKILL")
    yield* promise(() => chmod(path, 0o644))
    expect(Option.getOrThrow(yield* inspected).failure).toContain("EACCES")
  }),
)

it.effect("reports a system for which llama.cpp has no build", () =>
  Effect.gen(function* () {
    vi.stubGlobal("process", Object.create(process, { arch: { value: "riscv64" } }))
    const error = yield* Effect.flip(inspect((inspector) => inspector.llamaServer))
    expect(error.message).toContain("riscv64")
  }),
)

it.effect("tells missing model files from damaged ones and leaves both alone", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.model("f2llm-v2-80m"))
    expect(yield* inspected).toEqual(Option.some({ needsDownload: true, damaged: [] }))
    const file = join(directory, "models/f2llm-v2-80m-mrad-q8_0.gguf")
    yield* promise(() => mkdir(dirname(file)))
    yield* promise(() => writeFile(file, "half"))
    expect(yield* inspected).toEqual(Option.some({ needsDownload: false, damaged: [file] }))
    expect(yield* promise(() => readFile(file, "utf8"))).toBe("half")

    expect(yield* inspect((inspector) => inspector.model("own-model"))).toEqual(Option.none())
    expect(yield* inspect((inspector) => inspector.model(SPARSE_DOCUMENT_MODEL))).toEqual(
      Option.some({ needsDownload: true, damaged: [] }),
    )
  }),
)

it.effect("asks servers of the user for the model and for their state", () =>
  Effect.gen(function* () {
    const server = createServer((request, response) => {
      if (request.url === "/v1/models") response.end(JSON.stringify({ data: [{ id: "mine" }] }))
      else response.writeHead(request.url === "/health" ? 200 : 404).end()
    })
    yield* promise(() => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const served = (model: string) => inspect((inspector) => inspector.servedModel(url, model))
    const ready = inspect((inspector) => inspector.server(url))
    yield* served("mine")
    yield* ready
    expect((yield* Effect.flip(served("other"))).message).toContain('does not expose "other"')
    yield* promise(() => new Promise((done) => server.close(done)))
    expect((yield* Effect.flip(served("mine"))).message).toContain("Could not read models")
    expect((yield* Effect.flip(ready)).message).toContain("is not ready")
  }),
)

it.effect("notices when requests to this machine do not arrive", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.localConnections)
    yield* inspected
    vi.stubGlobal("fetch", async () => new Response(null, { status: 502 }))
    expect((yield* Effect.flip(inspected)).message).toBe("HTTP 502")
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed", { cause: new Error("proxy refused") })
    })
    expect((yield* Effect.flip(inspected)).message).toBe("proxy refused")
    vi.stubGlobal("fetch", () => new Promise(() => {}))
    const silent = yield* Effect.forkChild(Effect.flip(inspected), { startImmediately: true })
    yield* TestClock.adjust("5 seconds")
    expect((yield* Fiber.join(silent)).message).toBe("no answer after 5 seconds")
  }),
)

it.effect("reads an index without changing the project", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.index)
    expect(yield* inspected).toEqual(Option.none())
    expect(yield* promise(() => readdir(project))).toEqual([])

    yield* createIndex
    const files = yield* promise(() => readdir(join(project, ".pix")))
    const found = Option.getOrThrow(yield* inspected)
    expect(found).toMatchObject({
      layout: "current",
      lacksBase: false,
      meta: { model: TEST_INDEX_CONTRACT.model, diagnostics: [] },
    })
    expect(yield* promise(() => readdir(join(project, ".pix")))).toEqual(files)

    const writer = new DatabaseSync(".pix/index.db")
    writer.exec("PRAGMA journal_mode = WAL; UPDATE index_meta SET last_index = 7")
    expect(Option.getOrThrow(yield* inspected)).toMatchObject({ meta: { lastIndex: 7 } })
    writer.close()
  }),
)

it.effect("recognizes indexes that are incomplete or belong to another version", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.index)
    const file = resolve(".pix/index.db")
    yield* createIndex
    change(file, "INSERT INTO base_ref VALUES (1, 'base', 1, 1, 1, 1)")
    expect(Option.getOrThrow(yield* inspected)).toMatchObject({ lacksBase: true })
    change(
      ".pix/base.db",
      "CREATE TABLE base_info (id TEXT); INSERT INTO base_info VALUES ('base')",
    )
    expect(Option.getOrThrow(yield* inspected)).toMatchObject({ lacksBase: false })

    change(file, "INSERT INTO pix_migrations (migration_id, name) VALUES (999, 'later')")
    expect(yield* inspected).toEqual(Option.some({ layout: "newer" }))
    change(file, "DELETE FROM pix_migrations WHERE migration_id > 5")
    expect(yield* inspected).toEqual(Option.some({ layout: "older" }))
  }),
)

it.effect("treats an empty database as no index and names a damaged one", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.index)
    const file = resolve(".pix/index.db")
    yield* createIndex
    change(file, "DELETE FROM index_meta")
    expect(yield* inspected).toEqual(Option.none())
    yield* promise(() => writeFile(file, ""))
    expect(yield* inspected).toEqual(Option.none())
    yield* promise(() => writeFile(file, "no database ".repeat(100)))
    expect(yield* Effect.flip(inspected)).toMatchObject({
      reason: "damaged",
      path: ".pix/index.db",
      message: "file is not a database",
    })
  }),
)

it.effect("finds damage inside of an index", () =>
  Effect.gen(function* () {
    yield* createIndex
    const file = resolve(".pix/index.db")
    const bytes = yield* promise(() => readFile(file))
    bytes.fill(0xff, 4096 * 3, 4096 * 6)
    yield* promise(() => writeFile(file, bytes))
    const error = yield* Effect.flip(inspect((inspector) => inspector.index))
    expect(error.reason).toBe("damaged")
    expect(error.message).toMatch(/^[^\n]+$/)
  }),
)

it.effect("does not take a write by another process for damage", () =>
  Effect.gen(function* () {
    yield* createIndex
    const file = resolve(".pix/index.db")
    const intact = readFileSync(file)
    const inspected = inspect((inspector) => inspector.index)
    const tearDuring = (failures: number) => {
      let looks = 0
      writeFileSync(file, "half written ".repeat(100))
      fake.beforeStat = (path) => {
        // The second look at the file follows a failure.
        if (path !== ".pix/index.db" || ++looks % 2 === 1) return
        writeFileSync(file, looks / 2 < failures ? "torn ".repeat(500 + looks) : intact)
      }
    }
    tearDuring(1)
    expect(Option.isSome(yield* inspected)).toBe(true)
    tearDuring(9)
    expect(yield* Effect.flip(inspected)).toMatchObject({ reason: "locked" })
  }),
)

it.effect("reads no index whose last write was interrupted", () =>
  Effect.gen(function* () {
    yield* createIndex
    const inspected = inspect((inspector) => inspector.index)
    const wal = resolve(".pix/index.db-wal")
    yield* promise(() => writeFile(wal, ""))
    expect(Option.isSome(yield* inspected)).toBe(true)
    yield* promise(() => writeFile(wal, "frames"))
    const files = yield* promise(() => readdir(".pix"))
    expect(yield* Effect.flip(inspected)).toMatchObject({ reason: "unchecked" })
    expect(yield* promise(() => readdir(".pix"))).toEqual(files)
  }),
)

it.effect("tells a locked index from a damaged one", () =>
  Effect.gen(function* () {
    yield* createIndex
    const writer = new DatabaseSync(".pix/index.db")
    writer.exec("PRAGMA journal_mode = WAL; UPDATE index_meta SET last_index = 7")
    writer.exec("PRAGMA locking_mode = EXCLUSIVE; UPDATE index_meta SET last_index = 8")
    const error = yield* Effect.flip(inspect((inspector) => inspector.index))
    writer.close()
    expect(error).toMatchObject({ reason: "locked", message: "another process is writing it" })
  }),
)

it.effect("knows whether pix keeps models loaded", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.sharesModels)
    expect(yield* inspected).toBe(true)
    vi.stubEnv("PIX_KEEP_ALIVE", "0")
    expect(yield* inspected).toBe(false)
  }),
)

it.effect("reads the embedding cache only when there is one", () =>
  Effect.gen(function* () {
    const inspected = inspect((inspector) => inspector.embeddingCache)
    const file = join(directory, "cache/embeddings.db")
    expect(yield* inspected).toEqual(Option.some(file))
    yield* promise(() => mkdir(dirname(file)))
    expect(yield* promise(() => readdir(dirname(file)))).toEqual([])
    yield* promise(() => writeFile(file, "no database ".repeat(100)))
    expect(yield* Effect.flip(inspected)).toMatchObject({ path: file, reason: "damaged" })
    yield* promise(() => rm(file))
    change(file, "CREATE TABLE embeddings (key TEXT)")
    expect(yield* inspected).toEqual(Option.some(file))
    vi.stubEnv("PIX_EMBEDDING_CACHE", "off")
    expect(yield* inspected).toEqual(Option.none())
  }),
)

it.effect("names directories that pix cannot write, without creating any", () =>
  Effect.gen(function* () {
    const models = inspect((inspector) => inspector.modelDirectory)
    const others = inspect((inspector) => inspector.otherDirectories)
    const path = join(directory, "models")
    expect(yield* models).toEqual({ path })
    expect((yield* others).map(({ failure }) => failure)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(yield* inspect((inspector) => inspector.projectDirectory)).toEqual(Option.none())
    expect(yield* promise(() => readdir(directory))).toEqual(["project"])

    yield* promise(() => writeFile(path, ""))
    expect(yield* models).toEqual({
      path,
      failure: { kind: "not-a-directory", message: `${path} is not a directory` },
    })
    vi.stubEnv("PIX_MODEL_DIR", join(path, "inside"))
    expect((yield* models).failure?.kind).toBe("not-a-directory")
    vi.stubEnv("PIX_EMBEDDING_CACHE", "off")
    vi.stubEnv("PIX_QUERY_LOG", "off")
    expect(yield* others).toHaveLength(2)
  }),
)

it.runIf(hasPermissions)("names files and directories without permission", async () => {
  const failure = () =>
    Effect.runPromise(
      inspect((inspector) => inspector.projectDirectory).pipe(
        Effect.map((found) => Option.getOrThrow(found).message),
      ),
    )
  await mkdir(".pix")
  await writeFile(".pix/index.db", "", { mode: 0o444 })
  expect(await failure()).toContain("index.db is not readable and writable (EACCES)")
  await chmod(".pix/index.db", 0o000)
  const unreadable = inspect((inspector) => inspector.index)
  expect(await Effect.runPromise(Effect.flip(unreadable))).toMatchObject({ reason: "no-access" })
  await chmod(".pix", 0o555)
  expect(await failure()).toContain(".pix is not readable and writable (EACCES)")
  await chmod(".pix", 0o755)
  await chmod(project, 0o000)
  const models = join(project, "models")
  vi.stubEnv("PIX_MODEL_DIR", models)
  const inspected = await Effect.runPromise(inspect((inspector) => inspector.modelDirectory))
  await chmod(project, 0o755)
  expect(inspected.failure).toEqual({
    kind: "no-access",
    message: `${models} cannot be opened (EACCES)`,
  })
})
