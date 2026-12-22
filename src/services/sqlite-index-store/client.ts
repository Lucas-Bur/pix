import { createRequire } from "node:module"

import { NodePath } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { getPlatformPackageName } from "@sqliteai/sqlite-vector"
import { Context, Effect, Layer, Path, Schema, String } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"

import { IndexMigratorLive } from "./migrations.js"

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
        yield* fs.makeDirectory(path.dirname(filename), { recursive: true })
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
              [sql`PRAGMA foreign_keys = ON`, sqlite.loadExtension(getVectorExtensionPath())],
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

/** Production index database at `.pix/index.db`. */
export const SqliteIndexDatabaseLive = sqliteIndexDatabaseLayer(".pix/index.db")
