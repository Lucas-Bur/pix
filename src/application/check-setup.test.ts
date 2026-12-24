import { homedir } from "node:os"

import { NodePath } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Option } from "effect"
import { vi } from "vitest"

import {
  makeConfigJson,
  TEST_CONFIG_JSON,
  TEST_INDEX_CONTRACT,
} from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import type { IndexDiagnostic } from "../domain/diagnostics.js"
import { AliasStoreError, ConfigError, ModelLoadError, StoreError } from "../domain/errors.js"
import { INDEX_CONTENT_VERSION, type IndexMeta } from "../domain/index-data.js"
import type { ParserName } from "../domain/parsers.js"
import {
  ConfigStore,
  ModelServer,
  ProjectRegistry,
  QueryAliasStore,
  Scanner,
  SetupInspector,
} from "../domain/ports.js"
import type { IndexInspection, ParserState, SetupCheckId } from "../domain/setup.js"
import { ConfigStoreLive } from "../services/config-store.js"
import { QueryAliasStoreLive } from "../services/query-alias-store.js"
import { CheckSetup, CheckSetupLive } from "./check-setup.js"

const { sparseContract, ...contract } = TEST_INDEX_CONTRACT

const indexWith = (meta: Partial<IndexMeta> = {}, lacksBase = false): IndexInspection => ({
  layout: "current",
  lacksBase,
  meta: {
    ...contract,
    lastIndex: 1,
    contentVersion: INDEX_CONTENT_VERSION,
    diagnostics: [],
    devices: {},
    ...meta,
  },
  sparseContract,
})

/** Inspector of a machine on which everything is in order. */
const healthy: SetupInspector["Service"] = {
  runtime: Effect.succeed({ node: "24.1.0", minimumNode: "22.19.0", failures: [] }),
  parsers: (names) => Effect.succeed(new Map([...names].map((name) => [name, "usable"]))),
  llamaServer: Effect.succeedSome({ path: "/bin/llama-server", isPortable: false, version: "1" }),
  model: () => Effect.succeedSome({ needsDownload: false, damaged: [] }),
  servedModel: () => Effect.void,
  server: () => Effect.void,
  localConnections: Effect.void,
  index: Effect.succeedSome(indexWith()),
  projectDirectory: Effect.succeedNone,
  embeddingCache: Effect.succeedSome("/cache/embeddings.db"),
  modelDirectory: Effect.succeed({ path: "/models" }),
  otherDirectories: Effect.succeed([{ path: "/parsers" }]),
}

interface Setup {
  readonly inspector?: Partial<SetupInspector["Service"]>
  readonly contents?: FileTree
  readonly files?: readonly string[]
  readonly configStore?: Layer.Layer<ConfigStore>
  readonly aliasStore?: Layer.Layer<QueryAliasStore>
  readonly running?: boolean
}

/** Run all checks and return them by their id. */
const check = ({
  inspector,
  contents = { ".pix/config.json": TEST_CONFIG_JSON },
  files = ["a.ts"],
  configStore,
  aliasStore,
  running = false,
}: Setup = {}) => {
  const status = { pid: 7, models: [{ model: "m", useCpu: false, clients: 1 }] }
  const infrastructure = Layer.mergeAll(
    configStore ?? ConfigStoreLive,
    aliasStore ?? QueryAliasStoreLive,
    Layer.succeed(SetupInspector, { ...healthy, ...inspector }),
    Layer.mock(ModelServer, { status: Effect.succeed(running ? status : null) }),
    Layer.mock(ProjectRegistry, {
      resolve: (root) => {
        if (root === "gone") return Effect.fail(new StoreError({ message: "gone is no directory" }))
        return Effect.succeed(root === "empty/*" ? [] : [{ root, directory: "" }])
      },
    }),
    Layer.succeed(Scanner, {
      scanFiles: () =>
        Effect.succeed({
          files: files.map((path) => ({ path, mtimeMs: 1, size: 1 })),
          skipped: [],
          excludedRepositories: [],
        }),
    }),
  )
  return Effect.gen(function* () {
    const checks = yield* (yield* CheckSetup).check
    for (const { state, next } of checks) expect(next === undefined).toBe(state === "ok")
    return new Map(checks.map(({ id, ...finding }) => [id, finding]))
  }).pipe(
    Effect.provide(
      CheckSetupLive.pipe(
        Layer.provide(infrastructure),
        Layer.provide(Layer.merge(memoryFsLayer(contents), NodePath.layer)),
      ),
    ),
  )
}

const configured = (config: Parameters<typeof makeConfigJson>[0]): Setup => ({
  contents: { ".pix/config.json": makeConfigJson(config) },
})
const aliases = (roots: Readonly<Record<string, readonly string[]>>): FileTree => ({
  ".pix/config.json": TEST_CONFIG_JSON,
  ".pix/aliases.json": JSON.stringify(
    Object.fromEntries(
      Object.entries(roots).map(([name, paths]) => [name, { options: { roots: paths } }]),
    ),
  ),
})

it.effect("finds nothing wrong on a complete setup and leaves out what does not apply", () =>
  Effect.gen(function* () {
    const checks = yield* check()
    expect([...checks.keys()]).toEqual([
      "runtime",
      "settings",
      "project-directory",
      "index",
      "parsers",
      "llama-server",
      "dense-model",
      "sparse-model",
      "model-server",
      "model-directory",
      "embedding-cache",
      "user-directories",
      "local-connections",
    ] satisfies SetupCheckId[])
    expect([...checks.values()].map(({ state }) => state)).toEqual([...checks].map(() => "ok"))
  }),
)

it.effect("treats a new project and missing downloads as information", () =>
  Effect.gen(function* () {
    const checks = yield* check({
      contents: {},
      files: ["README.md"],
      inspector: {
        index: Effect.succeedNone,
        llamaServer: Effect.succeedNone,
        model: () => Effect.succeedSome({ needsDownload: true, damaged: [] }),
        embeddingCache: Effect.succeedNone,
      },
    })
    expect([...checks.values()].filter(({ state }) => state !== "ok")).toEqual([])
    expect(checks.get("settings")?.message).toContain("defaults")
    expect(checks.get("index")?.message).toContain("none yet")
    expect(checks.get("parsers")?.message).toContain("No file")
    expect(checks.get("llama-server")?.message).toContain("downloads it")
    expect(checks.get("dense-model")?.message).toContain("downloads it")
    expect(checks.get("embedding-cache")?.message).toContain("PIX_EMBEDDING_CACHE=off")
  }),
)

it.effect("still checks everything else when the settings are invalid", () =>
  Effect.gen(function* () {
    const checks = yield* check({
      contents: { ".pix/config.json": '{ "overlapLines": "x" }' },
      inspector: { index: Effect.succeedSome(indexWith({ model: "other" })) },
    })
    expect(checks.get("settings")).toMatchObject({
      state: "problem",
      message: expect.stringMatching(/^Invalid \.pix\/config\.json\. overlapLines: [^\n]+$/),
      next: "Fix .pix/config.json, or delete it to start with the defaults",
    })
    expect(checks.get("dense-model")?.state).toBe("warning")
    for (const id of ["index", "parsers", "llama-server", "sparse-model"] as const)
      expect(checks.get(id)?.state).toBe("ok")
  }),
)

it.effect("names where invalid settings are when they are not in this directory", () =>
  Effect.gen(function* () {
    const unreadable = (error: ConfigError) =>
      Layer.mock(ConfigStore, {
        readConfig: Effect.fail(error),
        configExists: Effect.succeed(false),
      })
    const denied = yield* check({
      configStore: unreadable(new ConfigError({ message: "Failed to read config.json" })),
    })
    expect(denied.get("settings")?.next).toContain("access")

    const main = Layer.mock(ConfigStore, {
      readConfig: Effect.succeed(DEFAULT_CONFIG),
      configExists: Effect.succeed(false),
    })
    const shared = yield* check({ configStore: main })
    expect(shared.get("settings")?.message).toContain("main checkout")
  }),
)

it.effect("does not scan the home directory", () =>
  Effect.gen(function* () {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(homedir())
    const checks = yield* check({ contents: {} }).pipe(
      Effect.ensuring(Effect.sync(() => cwd.mockRestore())),
    )
    expect(checks.get("settings")).toMatchObject({
      state: "warning",
      message: expect.stringContaining("is not a project"),
    })
    expect(checks.has("parsers")).toBe(false)
    expect(checks.has("index")).toBe(false)
    expect(checks.get("llama-server")?.state).toBe("ok")
  }),
)

it.effect("reports aliases that cannot be searched, and the default alias as a problem", () =>
  Effect.gen(function* () {
    const stateOf = (contents: FileTree) =>
      Effect.map(check({ contents }), (checks) => checks.get("aliases"))
    expect(yield* stateOf(aliases({ docs: ["../docs"], all: [] }))).toMatchObject({
      state: "ok",
      message: "all, docs",
    })
    expect(yield* stateOf(aliases({ docs: ["gone"] }))).toMatchObject({
      state: "warning",
      message: expect.stringContaining("docs: gone is no directory"),
    })
    expect(yield* stateOf(aliases({ default: ["empty/*"] }))).toMatchObject({
      state: "problem",
      message: expect.stringContaining("default: There is no Git repository in empty/*"),
    })
    expect(yield* stateOf({ ".pix/aliases.json": "{" })).toMatchObject({
      state: "problem",
      next: expect.stringContaining("Fix the file"),
    })
    const denied = new AliasStoreError({
      message: "Failed to read aliases.json",
      cause: { reason: "PermissionDenied", message: "no access" },
    })
    const checks = yield* check({
      aliasStore: Layer.mock(QueryAliasStore, { list: Effect.fail(denied) }),
    })
    expect(checks.get("aliases")?.next).toContain("access")
  }),
)

it.effect.each<[string, Partial<SetupInspector["Service"]>, SetupCheckId, object]>([
  [
    "modules that do not load",
    { runtime: Effect.succeed({ node: "24.1.0", minimumNode: "22.19.0", failures: ["x: y"] }) },
    "runtime",
    { state: "problem", message: expect.stringContaining("x: y") },
  ],
  [
    "an old Node.js",
    { runtime: Effect.succeed({ node: "22.9.0", minimumNode: "22.19.0", failures: [] }) },
    "runtime",
    { state: "warning", next: "Install Node.js 22.19.0 or later" },
  ],
  [
    "a project without write access",
    { projectDirectory: Effect.succeedSome("no access") },
    "project-directory",
    { state: "problem", message: expect.stringContaining("no access") },
  ],
  [
    "a damaged index",
    { index: Effect.fail(new StoreError({ message: "malformed" })) },
    "index",
    { state: "problem", message: "malformed", next: "Delete .pix/index.db, then run pix index" },
  ],
  [
    "an old index",
    { index: Effect.succeedSome({ layout: "older" }) },
    "index",
    { state: "warning", next: "pix index" },
  ],
  [
    "an index with old chunks",
    { index: Effect.succeedSome(indexWith({ contentVersion: INDEX_CONTENT_VERSION - 1 })) },
    "index",
    { state: "warning", message: expect.stringContaining("older pix version") },
  ],
  [
    "an index of a newer version",
    { index: Effect.succeedSome({ layout: "newer" }) },
    "index",
    { state: "warning", next: expect.stringContaining("npm install") },
  ],
  [
    "an index with newer chunks",
    { index: Effect.succeedSome(indexWith({ contentVersion: INDEX_CONTENT_VERSION + 1 })) },
    "index",
    { state: "warning", message: expect.stringContaining("newer pix version") },
  ],
  [
    "a worktree without its base index",
    { index: Effect.succeedSome(indexWith({}, true)) },
    "index",
    { state: "warning", message: expect.stringContaining("base.db") },
  ],
  [
    "an index of another model",
    { index: Effect.succeedSome(indexWith({ model: 'llama.cpp:["jina-v2-code","x",768]' })) },
    "index",
    {
      state: "warning",
      message: expect.stringContaining("jina-v2-code, but the settings select f2llm-v2-80m"),
    },
  ],
  [
    "an index with another chunk size",
    { index: Effect.succeedSome(indexWith({ chunkTokens: 100 })) },
    "index",
    { state: "warning", message: expect.stringContaining("settings of the models or chunks") },
  ],
  [
    "a system without llama.cpp",
    {
      llamaServer: Effect.fail(
        new StoreError({ message: "pix cannot install it. Install llama.cpp yourself." }),
      ),
    },
    "llama-server",
    { state: "problem", message: "pix cannot install it", next: "Install llama.cpp yourself." },
  ],
  [
    "a llama-server on PATH that does not start",
    {
      llamaServer: Effect.succeedSome({ path: "/x", isPortable: false, failure: "no libgomp" }),
    },
    "llama-server",
    { state: "problem", next: expect.stringContaining("PATH") },
  ],
  [
    "a downloaded llama-server that does not start",
    { llamaServer: Effect.succeedSome({ path: "/x", isPortable: true, failure: "no libgomp" }) },
    "llama-server",
    { state: "problem", next: expect.stringContaining("glibc") },
  ],
  [
    "a damaged model",
    { model: () => Effect.succeedSome({ needsDownload: false, damaged: ["/m.gguf"] }) },
    "sparse-model",
    { state: "problem", message: expect.stringContaining("/m.gguf") },
  ],
  [
    "a damaged cache",
    { embeddingCache: Effect.fail(new StoreError({ message: "malformed", path: "/c.db" })) },
    "embedding-cache",
    { state: "warning", next: expect.stringContaining("Delete /c.db") },
  ],
  [
    "directories without write access",
    { otherDirectories: Effect.succeed([{ path: "/p", failure: "no access to /p" }]) },
    "user-directories",
    { state: "warning", message: expect.stringContaining("no access to /p") },
  ],
  [
    "a proxy between pix and its servers",
    { localConnections: Effect.fail(new StoreError({ message: "refused" })) },
    "local-connections",
    { state: "problem", next: expect.stringContaining("NO_PROXY") },
  ],
  [
    "a check that crashes",
    { modelDirectory: Effect.die(new Error("boom")) },
    "model-directory",
    { state: "warning", message: "This check failed: boom" },
  ],
])("reports %s and keeps the other checks", ([, inspector, id, expected]) =>
  Effect.gen(function* () {
    const checks = yield* check({ inspector })
    expect(checks.get(id)).toMatchObject(expected)
    expect(checks.size).toBe(13)
  }),
)

it.effect("checks no parser while the native modules are broken", () =>
  Effect.gen(function* () {
    const checks = yield* check({
      inspector: {
        runtime: Effect.succeed({ node: "24.1.0", minimumNode: "22.19.0", failures: ["x"] }),
        parsers: () => Effect.die("must not run"),
      },
    })
    expect(checks.get("parsers")?.message).toContain("Not checked")
  }),
)

it.effect("reports only the parsers that files of the project need", () =>
  Effect.gen(function* () {
    const withStates = (states: Readonly<Partial<Record<ParserName, ParserState>>>) =>
      Effect.map(
        check({
          files: ["a.go", "b.go", "c.py", "d.rs", "e.md"],
          inspector: {
            parsers: (names) =>
              Effect.succeed(new Map([...names].map((name) => [name, states[name] ?? "usable"]))),
          },
        }),
        (checks) => checks.get("parsers"),
      )
    expect(yield* withStates({ java: "missing" })).toMatchObject({ state: "ok" })
    expect(yield* withStates({ go: "missing", python: "broken" })).toMatchObject({
      state: "warning",
      message: expect.stringContaining("2 go, 1 python"),
      next: "pix parser add go python",
    })
    expect(yield* withStates({ go: "missing", rust: "crashing" })).toMatchObject({
      state: "problem",
      next: "pix parser remove rust, then pix parser add rust",
    })
  }),
)

it.effect("names files that the index leaves out, but not unknown file types", () =>
  Effect.gen(function* () {
    const withDiagnostics = (diagnostics: readonly IndexDiagnostic[]) =>
      Effect.map(
        check({ inspector: { index: Effect.succeedSome(indexWith({ diagnostics })) } }),
        (checks) => checks.get("skipped-files"),
      )
    const unknown = { kind: "skipped-file", file: "a.png", message: "unknown extension" } as const
    expect(yield* withDiagnostics([unknown])).toBeUndefined()
    expect(
      yield* withDiagnostics([
        unknown,
        { kind: "skipped-file", file: "big.json", message: "2 MB exceed the limit" },
        { kind: "skipped-secret", file: "key.pem", message: "secret" },
      ]),
    ).toMatchObject({
      state: "warning",
      message:
        "The index leaves out 2 files: 1 with a private key or access token, 1 too large or not readable",
    })
  }),
)

it.effect("asks the servers of the user instead of looking for model files", () =>
  Effect.gen(function* () {
    const url = "http://127.0.0.1:9000"
    const settings = (model: string) =>
      configured({
        embedder: { model, llamaServer: { managed: false, url } },
        reranker: { managed: false, url, candidates: 5 },
      })
    const working = yield* check(settings("own"))
    expect(working.get("dense-model")?.message).toBe(`Your server at ${url} offers own`)
    expect(working.get("reranker")?.message).toBe(`Your server at ${url} is ready`)

    const failure = Effect.fail(new ModelLoadError({ model: "own", message: "refused" }))
    const inspector = { servedModel: () => failure, server: () => failure }
    const own = yield* check({ ...settings("own"), inspector })
    expect(own.get("dense-model")).toMatchObject({
      state: "problem",
      message: "refused",
      next: expect.stringContaining("--model f2llm-v2-80m"),
    })
    expect(own.get("reranker")?.next).toContain("--reranker off")
    const preset = yield* check({ ...settings("jina-v2-code"), inspector })
    expect(preset.get("dense-model")?.next).toContain("--model jina-v2-code")
  }),
)

it.effect("checks the managed reranker only while it is on", () =>
  Effect.gen(function* () {
    const reranker = { managed: true, url: "http://127.0.0.1:8091", candidates: 5 }
    const on = yield* check(configured({ reranker }))
    expect(on.get("reranker")?.message).toContain("bge-reranker-v2-m3")
    const off = yield* check(configured({ reranker: { ...reranker, enabled: false } }))
    expect(off.has("reranker")).toBe(false)
  }),
)

it.effect("reports a managed model that has no preset", () =>
  Effect.gen(function* () {
    const checks = yield* check({
      ...configured({ embedder: { model: "own", llamaServer: { managed: true } } }),
      inspector: {
        model: (name) =>
          Effect.succeed(
            name === "own" ? Option.none() : Option.some({ needsDownload: false, damaged: [] }),
          ),
      },
    })
    expect(checks.get("dense-model")).toMatchObject({
      state: "problem",
      next: expect.stringContaining("--server-url"),
    })
  }),
)

it.effect("needs a writable model directory only for downloads", () =>
  Effect.gen(function* () {
    const modelDirectory = Effect.succeed({ path: "/models", failure: "no access" })
    const stateWith = (inspector: Partial<SetupInspector["Service"]>) =>
      Effect.map(
        check({ inspector: { modelDirectory, ...inspector } }),
        (checks) => checks.get("model-directory")?.state,
      )
    expect(yield* stateWith({})).toBe("warning")
    expect(yield* stateWith({ llamaServer: Effect.succeedNone })).toBe("problem")
    expect(
      yield* stateWith({ model: () => Effect.succeedSome({ needsDownload: true, damaged: [] }) }),
    ).toBe("problem")
  }),
)

it.effect("shows the running model server", () =>
  Effect.gen(function* () {
    const checks = yield* check({ running: true })
    expect(checks.get("model-server")?.message).toBe("Running as process 7 with 1 model loaded")
  }),
)
