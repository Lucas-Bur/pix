import { execFile, type ExecFileException } from "node:child_process"
import { existsSync } from "node:fs"
import { access, constants, stat } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, Effect, Layer, Option, Predicate, Schema, String as Text } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import { ModelLoadError, StoreError } from "../domain/errors.js"
import type { ParserName } from "../domain/parsers.js"
import { SetupInspector } from "../domain/ports.js"
import type { ParserState, UserDirectoryInspection } from "../domain/setup.js"
import { SPARSE_DOCUMENT_MODEL } from "../domain/sparse.js"
import { rootMessage } from "../lib/errors/error-format.js"
import {
  embeddingCacheFile,
  modelDirectory,
  parserDirectory,
  projectRegistryDirectory,
  queryLogDirectory,
} from "../lib/model-directory.js"
import { pathExists, verifyFile } from "../lib/pinned-file.js"
import { MINIMUM_NODE_VERSION } from "../version.js"
import { locateLlamaServer } from "./llama-binary.js"
import { checkServedModel } from "./llama-embedder.js"
import { managedModelFiles } from "./managed-llama.js"
import { sparseQueryFiles } from "./sparse-embedder.js"
import { INDEX_PATH, INDEX_SCHEMA_VERSION } from "./sqlite-index-store/migrations.js"
import { makeIndexReader } from "./sqlite-index-store/reader.js"

const run = promisify(execFile)
const require = createRequire(import.meta.url)

/** A program that hangs must not block the report. */
const PROCESS_TIMEOUT_MS = 10_000
const SERVER_TIMEOUT = "5 seconds"

const errorCode = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") ? String(cause.code) : rootMessage(cause)

// === Programs and native modules ===

/** How a program ended that did not succeed. */
const describeExit = (
  error: ExecFileException,
): { readonly reason: string; readonly crashed: boolean } => {
  if (error.killed) return { reason: "it does not answer", crashed: true }
  if (error.signal) return { reason: `it ends with ${error.signal}`, crashed: true }
  const output = error.stderr?.toString().trim() ?? ""
  // Node.js prints a stack trace around the message.
  const line = /^\w*Error: (.+)$/mu.exec(output)?.[1] ?? output.split("\n")[0]
  if (line) return { reason: line, crashed: false }
  // A program that does not start at all has a text as its code.
  if (typeof error.code === "string") return { reason: error.message, crashed: false }
  return { reason: `it ends with code ${error.code}`, crashed: true }
}

/**
 * Run a script in a Node.js process of its own, because a damaged native module ends the process
 * that loads it. Returns nothing when the script succeeds.
 */
const tryInProcess = (script: string, ...args: readonly string[]) =>
  run(process.execPath, ["-e", script, ...args], {
    timeout: PROCESS_TIMEOUT_MS,
    windowsHide: true,
  }).then(() => undefined, describeExit)

const LOAD_MODULE = "require(process.argv[1])"
const LOAD_SQLITE_EXTENSION = `const { DatabaseSync } = require("node:sqlite")
new DatabaseSync(":memory:", { allowExtension: true }).loadExtension(process.argv[1])`

const inspectModule = async (
  name: string,
  script: string,
  locate: () => string | Promise<string>,
) => {
  try {
    const failure = await tryInProcess(script, await locate())
    return failure ? [`${name}: ${failure.reason}`] : []
  } catch (cause) {
    return [`${name}: ${rootMessage(cause).split("\n")[0]}`]
  }
}

const runtime = Effect.promise(async () => ({
  node: process.versions.node,
  minimumNode: MINIMUM_NODE_VERSION,
  failures: (
    await Promise.all([
      inspectModule("tree-sitter", LOAD_MODULE, () => require.resolve("tree-sitter")),
      inspectModule("sqlite-vector", LOAD_SQLITE_EXTENSION, async () => {
        // Loaded late, because the package itself can be missing.
        const { getVectorExtensionPath } = await import("./sqlite-index-store/client.js")
        return getVectorExtensionPath()
      }),
    ])
  ).flat(),
}))

const inspectParser = async (name: ParserName): Promise<ParserState> => {
  // Loaded late, because this needs the native module that `runtime` checks.
  const { bindingPath, isParserInstalled, isParserUsable } =
    await import("../lib/parsing/load-parser.js")
  if (!isParserInstalled(name)) return "missing"
  const failure = await tryInProcess(LOAD_MODULE, bindingPath(name))
  if (failure?.crashed) return "crashing"
  return isParserUsable(name) ? "usable" : "broken"
}

const llamaServer = Effect.tryPromise({
  try: async () => {
    const located = await locateLlamaServer(modelDirectory())
    if (!located) return Option.none()
    return run(located.path, ["--version"], {
      timeout: PROCESS_TIMEOUT_MS,
      windowsHide: true,
    }).then(
      ({ stdout, stderr }) => {
        const version = /^version: (.+)$/mu.exec(`${stderr}\n${stdout}`)?.[1]?.trim()
        return Option.some({ ...located, ...(version && { version }) })
      },
      (error: ExecFileException) =>
        Option.some({ ...located, failure: describeExit(error).reason }),
    )
  },
  catch: (cause) => new StoreError({ message: rootMessage(cause), cause }),
})

// === Files and directories ===

const model = (name: string) =>
  Effect.promise(async (signal) => {
    const files = managedModelFiles(name)
    if (!files) return Option.none()
    const isIntact = (path: string, hash: string) =>
      verifyFile(path, hash, signal).then(
        () => true,
        () => false,
      )
    let needsDownload = false
    const damaged: string[] = []
    for (const { path, hash } of files) {
      if (!(await pathExists(path))) needsDownload = true
      else if (!(await isIntact(path, hash))) damaged.push(path)
    }
    for (const { path, hash } of name === SPARSE_DOCUMENT_MODEL ? sparseQueryFiles() : [])
      if (!(await isIntact(path, hash))) needsDownload = true
    return Option.some({ needsDownload, damaged })
  })

/** Why pix cannot write to a file or directory that exists. */
const writeFailure = (path: string, mode: number) =>
  access(path, mode).then(
    () => undefined,
    (cause: unknown) => `${path} is not readable and writable (${errorCode(cause)})`,
  )

/** Why pix cannot write to a directory, or create it when it does not exist yet. */
const directoryFailure = async (directory: string): Promise<string | undefined> => {
  const path = resolve(directory)
  try {
    if (!(await stat(path)).isDirectory()) return `${path} is not a directory`
  } catch (cause) {
    const parent = dirname(path)
    if (errorCode(cause) === "ENOENT" && parent !== path) return directoryFailure(parent)
    return `${path} cannot be opened (${errorCode(cause)})`
  }
  return writeFailure(path, constants.R_OK | constants.W_OK | constants.X_OK)
}

/** Why pix cannot write a file, or create it when it does not exist yet. */
const fileFailure = async (file: string) =>
  (await directoryFailure(dirname(file))) ??
  ((await pathExists(file)) ? writeFailure(file, constants.R_OK | constants.W_OK) : undefined)

const inspectPath = async (
  path: string,
  findFailure: (path: string) => Promise<string | undefined>,
): Promise<UserDirectoryInspection> => {
  const failure = await findFailure(path)
  return { path, ...(failure !== undefined && { failure }) }
}

const otherDirectories = Effect.promise(() => {
  const cache = embeddingCacheFile()
  const log = queryLogDirectory()
  return Promise.all([
    inspectPath(parserDirectory(), directoryFailure),
    inspectPath(projectRegistryDirectory(), directoryFailure),
    ...(log === null ? [] : [inspectPath(log, directoryFailure)]),
    ...(cache === null ? [] : [inspectPath(cache, fileFailure)]),
  ])
})

// === Databases ===

/**
 * Open a database only for reading. SQLite would create two files next to it even then, unless the
 * address promises that nobody changes it. That holds when no other process has it open.
 */
const openForReading = (filename: string) =>
  Effect.gen(function* () {
    const address = pathToFileURL(filename)
    address.searchParams.set("immutable", "1")
    const context = yield* Layer.build(
      SqliteClient.layer({
        filename: existsSync(`${filename}-wal`) ? filename : address.href,
        readonly: true,
        transformQueryNames: Text.camelToSnake,
        transformResultNames: Text.snakeToCamel,
      }),
    )
    const sql = Context.get(context, SqlClient.SqlClient)
    const rows = yield* sql<{ readonly quickCheck: string }>`PRAGMA quick_check(1)`
    const result = rows[0]?.quickCheck
    if (result !== "ok") {
      return yield* new StoreError({
        message: result?.split("\n").at(-1) ?? "no answer",
        path: filename,
      })
    }
    return sql
  })

const LayoutRow = Schema.Struct({ version: Schema.Finite })
const BaseRow = Schema.Struct({ id: Schema.String })
const CountRow = Schema.Struct({ count: Schema.Finite })

/** Number of the last migration, or nothing for a database without tables. */
const readLayout = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const { count } = yield* SqlSchema.findOne({
      Request: Schema.Void,
      Result: CountRow,
      execute: () => sql`SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'pix_migrations'`,
    })(undefined)
    if (count === 0) return undefined
    const { version } = yield* SqlSchema.findOne({
      Request: Schema.Void,
      Result: LayoutRow,
      execute: () => sql`SELECT COALESCE(MAX(migration_id), 0) AS version FROM pix_migrations`,
    })(undefined)
    return version
  })

const lacksBase = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const needed = yield* SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: BaseRow,
      execute: () => sql`SELECT base_id AS id FROM base_ref`,
    })(undefined)
    if (Option.isNone(needed)) return false
    return yield* Effect.gen(function* () {
      const base = yield* openForReading(".pix/base.db")
      const { id } = yield* SqlSchema.findOne({
        Request: Schema.Void,
        Result: BaseRow,
        execute: () => base`SELECT id FROM base_info`,
      })(undefined)
      return id !== needed.value.id
    }).pipe(Effect.orElseSucceed(() => true))
  })

const inspectIndex = Effect.gen(function* () {
  if (!existsSync(INDEX_PATH)) return Option.none()
  const sql = yield* openForReading(INDEX_PATH)
  const layout = yield* readLayout(sql)
  if (layout === undefined) return Option.none()
  if (layout !== INDEX_SCHEMA_VERSION)
    return Option.some({ layout: layout < INDEX_SCHEMA_VERSION ? "older" : "newer" } as const)
  const reader = makeIndexReader(sql)
  const meta = yield* reader.selectMeta(undefined)
  const sparse = yield* reader.selectSparseMeta(undefined)
  // `pix reset` empties the database and keeps the file.
  if (Option.isNone(meta) || Option.isNone(sparse)) return Option.none()
  return Option.some({
    layout: "current" as const,
    meta: meta.value,
    sparseContract: sparse.value,
    lacksBase: yield* lacksBase(sql),
  })
}).pipe(
  Effect.scoped,
  Effect.mapError(
    (cause) =>
      new StoreError({
        message: `${INDEX_PATH} cannot be read: ${rootMessage(cause)}`,
        path: INDEX_PATH,
        cause,
      }),
  ),
)

const embeddingCache = Effect.suspend(() => {
  const file = embeddingCacheFile()
  if (file === null) return Effect.succeedNone
  if (!existsSync(file)) return Effect.succeedSome(file)
  return openForReading(file).pipe(
    Effect.scoped,
    Effect.as(Option.some(file)),
    Effect.mapError((cause) => new StoreError({ message: rootMessage(cause), path: file, cause })),
  )
})

// === Servers ===

/** Send a request to a server in this process, like to a llama-server. */
const localConnections = Effect.tryPromise({
  try: async (signal) => {
    const server = createServer((_request, response) => response.end())
    try {
      await new Promise<void>((done, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", done)
      })
      const address = server.address()
      const port = typeof address === "object" ? address?.port : undefined
      const response = await fetch(`http://127.0.0.1:${port}`, { signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  },
  catch: (cause) => new StoreError({ message: rootMessage(cause), cause }),
}).pipe(
  Effect.timeoutOrElse({
    duration: SERVER_TIMEOUT,
    orElse: () => Effect.fail(new StoreError({ message: "no answer after 5 seconds" })),
  }),
)

/** Inspector of this machine and the current project. */
export const SetupInspectorLive = Layer.effect(
  SetupInspector,
  Effect.gen(function* () {
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    return {
      runtime,
      parsers: (names) =>
        Effect.promise(async () => {
          const entries = [...names].map(async (name) => [name, await inspectParser(name)] as const)
          return new Map(await Promise.all(entries))
        }),
      llamaServer,
      model,
      servedModel: (url, name) => checkServedModel(http, new URL(url).origin, name, SERVER_TIMEOUT),
      server: (url) =>
        http.get(new URL("/health", url)).pipe(
          Effect.timeout(SERVER_TIMEOUT),
          Effect.asVoid,
          Effect.mapError(
            (cause) =>
              new ModelLoadError({
                message: `llama-server at ${url} is not ready`,
                model: url,
                cause,
              }),
          ),
        ),
      localConnections,
      index: inspectIndex,
      projectDirectory: Effect.promise(async () =>
        Option.fromUndefinedOr(await fileFailure(INDEX_PATH)),
      ),
      embeddingCache,
      modelDirectory: Effect.promise(() => inspectPath(modelDirectory(), directoryFailure)),
      otherDirectories,
    }
  }),
).pipe(Layer.provide(FetchHttpClient.layer))
