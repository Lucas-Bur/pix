import { execFile, type ExecFileException } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { access, constants, stat } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { promisify } from "node:util"

import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, Effect, Layer, Option, Predicate, Schema, String as Text } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import { ModelLoadError, StoreError, UnreadableDatabaseError } from "../domain/errors.js"
import type { LanguageName } from "../domain/parsers.js"
import { SetupInspector } from "../domain/ports.js"
import type {
  ParserState,
  PdfParserInspection,
  UserDirectoryInspection,
  WriteFailure,
} from "../domain/setup.js"
import { SPARSE_DOCUMENT_MODEL } from "../domain/sparse.js"
import { rootMessage } from "../lib/errors/error-format.js"
import { isDamaged, isLocked } from "../lib/errors/sqlite-error.js"
import { immutableAddress } from "../lib/immutable-address.js"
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
import { keepAliveMinutes } from "./model-server.js"
import { sparseQueryFiles } from "./sparse-embedder.js"
import { INDEX_PATH, INDEX_SCHEMA_VERSION } from "./sqlite-index-store/migrations.js"
import { makeIndexReader } from "./sqlite-index-store/reader.js"

const run = promisify(execFile)
const require = createRequire(import.meta.url)

/** Base index of a linked worktree. */
const BASE_PATH = ".pix/base.db"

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

const pdfParser: Effect.Effect<PdfParserInspection> = Effect.gen(function* () {
  // Loaded late, because this needs the native module that `runtime` checks.
  const { checkPdfParser } = yield* Effect.promise(() => import("./pdf-parser.js"))
  const { isParserInstalled } = yield* Effect.promise(() => import("../lib/parsing/load-parser.js"))
  if (!isParserInstalled("pdf")) return { state: "missing" as const }
  return yield* Effect.match(checkPdfParser(PROCESS_TIMEOUT_MS), {
    onSuccess: () => ({ state: "usable" as const }),
    onFailure: ({ message }) => ({ state: "broken" as const, reason: message }),
  })
})

const inspectParser = async (name: LanguageName): Promise<ParserState> => {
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
const accessFailure = (path: string, mode: number): Promise<WriteFailure | undefined> =>
  access(path, mode).then(
    () => undefined,
    (cause: unknown) => ({
      kind: "no-access",
      message: `${path} is not readable and writable (${errorCode(cause)})`,
    }),
  )

/** Why pix cannot write to a directory, or create it when it does not exist yet. */
const directoryFailure = async (directory: string): Promise<WriteFailure | undefined> => {
  const path = resolve(directory)
  try {
    if (!(await stat(path)).isDirectory())
      return { kind: "not-a-directory", message: `${path} is not a directory` }
  } catch (cause) {
    const parent = dirname(path)
    if (["ENOENT", "ENOTDIR"].includes(errorCode(cause)) && parent !== path)
      return directoryFailure(parent)
    return { kind: "no-access", message: `${path} cannot be opened (${errorCode(cause)})` }
  }
  return accessFailure(path, constants.R_OK | constants.W_OK | constants.X_OK)
}

/** Why pix cannot write a file, or create it when it does not exist yet. */
const fileFailure = async (file: string) =>
  (await directoryFailure(dirname(file))) ??
  ((await pathExists(file)) ? accessFailure(file, constants.R_OK | constants.W_OK) : undefined)

const inspectPath = async (
  path: string,
  findFailure: (path: string) => Promise<WriteFailure | undefined>,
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

/** Changes when another process writes to a database. */
const fingerprint = (file: string) =>
  [file, `${file}-wal`]
    .map((path) => statSync(path, { throwIfNoEntry: false }))
    .map((info) => (info ? `${info.size} ${info.mtimeMs}` : "none"))
    .join()

/**
 * Address for reading a database without creating files next to it. SQLite creates `-wal` and
 * `-shm` even for reading, unless both exist or the address promises that nobody writes. Returns
 * nothing when a write was interrupted and only a normal connection can complete it.
 */
const readingAddress = (file: string): string | undefined => {
  if (existsSync(`${file}-shm`) && existsSync(`${file}-wal`)) return file
  const interrupted = statSync(`${file}-wal`, { throwIfNoEntry: false })?.size
  return interrupted ? undefined : immutableAddress(file)
}

const WRITTEN = { reason: "locked", message: "another process is writing it" } as const

const describeFailure = (cause: unknown) => {
  if (isLocked(cause))
    return { reason: "locked", message: "another process is writing it" } as const
  return {
    reason: isDamaged(cause) ? ("damaged" as const) : ("unchecked" as const),
    message: rootMessage(cause),
  }
}

/** Check a database and read from it, without changing it or creating files next to it. */
const readDatabase = <A, E>(
  path: string,
  read: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>,
  attempts = 3,
): Effect.Effect<A, UnreadableDatabaseError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => access(path, constants.R_OK),
      catch: (cause) =>
        new UnreadableDatabaseError({
          path,
          reason: "no-access",
          message: errorCode(cause),
          cause,
        }),
    })
    const before = fingerprint(path)
    const filename = readingAddress(path)
    if (filename === undefined) {
      const message = "another process did not finish writing it"
      return yield* new UnreadableDatabaseError({ path, reason: "unchecked", message })
    }
    return yield* Effect.gen(function* () {
      const context = yield* Layer.build(
        SqliteClient.layer({
          filename,
          readonly: true,
          busyTimeout: "1 second",
          transformQueryNames: Text.camelToSnake,
          transformResultNames: Text.snakeToCamel,
        }),
      )
      const sql = Context.get(context, SqlClient.SqlClient)
      const [row] = yield* sql<{ readonly quickCheck: string }>`PRAGMA quick_check(1)`
      if (row?.quickCheck !== "ok") {
        const message = row?.quickCheck.split("\n").at(-1) ?? "no answer"
        return yield* new UnreadableDatabaseError({ path, reason: "damaged", message })
      }
      return yield* read(sql)
    }).pipe(
      Effect.scoped,
      Effect.catch((cause) => {
        // The promise that nobody writes was wrong, so the failure says nothing about the file.
        if (fingerprint(path) !== before) {
          if (attempts > 1) return readDatabase(path, read, attempts - 1)
          return Effect.fail(new UnreadableDatabaseError({ path, ...WRITTEN }))
        }
        return Effect.fail(
          cause instanceof UnreadableDatabaseError
            ? cause
            : new UnreadableDatabaseError({ path, cause, ...describeFailure(cause) }),
        )
      }),
    )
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
    if (!existsSync(BASE_PATH)) return true
    return yield* readDatabase(BASE_PATH, (base) =>
      SqlSchema.findOne({
        Request: Schema.Void,
        Result: BaseRow,
        execute: () => base`SELECT id FROM base_info`,
      })(undefined),
    ).pipe(
      Effect.match({
        onSuccess: ({ id }) => id !== needed.value.id,
        onFailure: ({ reason }) => reason === "damaged" || reason === "no-access",
      }),
    )
  })

const readIndex = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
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
  })

const embeddingCache = Effect.suspend(() => {
  const file = embeddingCacheFile()
  if (file === null) return Effect.succeedNone
  if (!existsSync(file)) return Effect.succeedSome(file)
  return readDatabase(file, () => Effect.succeedSome(file))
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
      pdfParser,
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
      index: Effect.suspend(() =>
        existsSync(INDEX_PATH) ? readDatabase(INDEX_PATH, readIndex) : Effect.succeedNone,
      ),
      projectDirectory: Effect.promise(async () =>
        Option.fromUndefinedOr(await fileFailure(INDEX_PATH)),
      ),
      embeddingCache,
      sharesModels: Effect.sync(() => keepAliveMinutes() > 0),
      modelDirectory: Effect.promise(() => inspectPath(modelDirectory(), directoryFailure)),
      otherDirectories,
    }
  }),
).pipe(Layer.provide(FetchHttpClient.layer))
