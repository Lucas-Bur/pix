import { existsSync } from "node:fs"
import { createRequire } from "node:module"

import { NodePath } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { getPlatformPackageName } from "@sqliteai/sqlite-vector"
import { Context, Effect, Layer, Path, Schema, String } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import { isSqlError } from "effect/sql/SqlError"

import { StoreError } from "../../domain/errors.js"
import { rootMessage } from "../../lib/errors/error-format.js"
import { isTooBroad } from "../../lib/project-directory.js"
import { IndexMigratorLive } from "./migrations.js"

const INDEX_PATH = ".pix/index.db"

const PlatformPackageSchema = Schema.Struct({ path: Schema.String })

/** Resolve sqlite-vector from its own package context for pnpm's isolated linker. */
const getVectorExtensionPath = (): string => {
  const projectRequire = createRequire(import.meta.url)
  const vectorRequire = createRequire(projectRequire.resolve("@sqliteai/sqlite-vector"))
  const platformPackage = vectorRequire(getPlatformPackageName())
  return Schema.decodeUnknownSync(PlatformPackageSchema)(platformPackage).path
}

const ensureDatabaseDirectory = (filename: string) =>
  filename === ":memory:"
    ? Effect.void
    : Effect.gen(function* () {
        const fs = yield* FileSystem
        const path = yield* Path.Path
        const directory = path.dirname(filename)
        yield* fs.makeDirectory(directory, { recursive: true })
        const gitignore = path.join(directory, ".gitignore")
        if (path.basename(directory) === ".pix" && !(yield* fs.exists(gitignore))) {
          yield* fs.writeFileString(gitignore, "*\n")
        }
      })

/** Build a migrated SQLite client with sqlite-vector loaded for one database path. */
export const sqliteIndexDatabaseLayer = (filename: string) => {
  const client = Layer.unwrap(
    ensureDatabaseDirectory(filename).pipe(
      Effect.provide(NodePath.layer),
      Effect.as(
        SqliteClient.layer({
          filename,
          transformQueryNames: String.camelToSnake,
          transformResultNames: String.snakeToCamel,
        }).pipe(
          Layer.tap((context) => {
            const sqlite = Context.get(context, SqliteClient.SqliteClient)
            const sql = Context.get(context, SqlClient.SqlClient)
            return Effect.all(
              [
                sql`PRAGMA foreign_keys = ON`,
                // Deleted text of a PDF must not stay in free pages.
                sql`PRAGMA secure_delete = ON`,
                sqlite.loadExtension(getVectorExtensionPath()),
              ],
              {
                discard: true,
              },
            )
          }),
        ),
      ),
    ),
  )

  return IndexMigratorLive.pipe(Layer.provideMerge(client))
}

/** Open an existing index database for reading. It is neither created nor migrated. */
export const readonlyIndexDatabaseLayer = (filename: string) =>
  SqliteClient.layer({
    filename,
    readonly: true,
    transformQueryNames: String.camelToSnake,
    transformResultNames: String.snakeToCamel,
  }).pipe(
    Layer.tap((context) =>
      Context.get(context, SqliteClient.SqliteClient).loadExtension(getVectorExtensionPath()),
    ),
  )

const isLocked = (cause: unknown): boolean =>
  isSqlError(cause) && cause.reason._tag === "LockTimeoutError"

/** Open the index of the current project, or an empty database in memory. */
const projectDatabaseLayer = (useFile: () => boolean) => {
  const database = Layer.unwrap(
    Effect.sync(() => sqliteIndexDatabaseLayer(useFile() ? INDEX_PATH : ":memory:")),
  )
  return database.pipe(
    Layer.catch((cause) => {
      const failure: Effect.Effect<typeof database, StoreError> = Effect.fail(
        new StoreError({
          message: `Could not open ${INDEX_PATH} in ${process.cwd()}: ${rootMessage(cause)}. ${
            isLocked(cause)
              ? "Another pix process is writing it, try again in a moment"
              : "If the file is damaged, delete it and run pix index"
          }`,
          path: INDEX_PATH,
          cause,
        }),
      )
      return Layer.unwrap(failure)
    }),
  )
}

/**
 * Production index database at `.pix/index.db`. A directory that is too broad to be a project gets
 * an empty database in memory until `pix init` creates its settings.
 */
export const SqliteIndexDatabaseLive = projectDatabaseLayer(
  () => !isTooBroad(process.cwd()) || existsSync(".pix/config.json"),
)

/** Database for commands that only look at an index. They must not create one. */
export const ExistingIndexDatabaseLive = projectDatabaseLayer(() => existsSync(INDEX_PATH))
