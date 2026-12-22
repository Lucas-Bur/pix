import { chmod, mkdir, rm } from "node:fs/promises"
import { dirname } from "node:path"

import { SqliteClient } from "@effect/sql-sqlite-node"
import { Clock, Context, Effect, Layer, Schema, Scope } from "effect"
import { SqlClient } from "effect/sql"
import { isSqlError } from "effect/sql/SqlError"
import * as SqlSchema from "effect/sql/SqlSchema"

import { StoreError } from "../domain/errors.js"
import { EmbeddingCache } from "../domain/ports.js"
import { contentHash } from "../lib/content-hash.js"
import { embeddingCacheFile } from "../lib/model-directory.js"

/** Size at which the least recently used entries are removed. */
const MAX_CACHE_BYTES = 1024 ** 3

const DAY_MS = 86_400_000

const EntryRow = Schema.Struct({
  key: Schema.String,
  vector: Schema.Uint8Array,
  usedDay: Schema.Finite,
})
const CountRow = Schema.Struct({ count: Schema.Finite })

/** Location and size limit of one cache database. */
export interface EmbeddingCacheOptions {
  readonly filename: string
  readonly maxBytes?: number
}

const removeFiles = (filename: string) =>
  Effect.tryPromise(async () => {
    for (const suffix of ["", "-wal", "-shm"]) await rm(filename + suffix, { force: true })
  })

/** SQLite result codes 11 (`SQLITE_CORRUPT`) and 26 (`SQLITE_NOTADB`). */
const isDamaged = (error: unknown) =>
  isSqlError(error) && /not a database|malformed/u.test(String(error.reason.cause))

const openDatabase = (filename: string) =>
  Effect.gen(function* () {
    if (filename !== ":memory:") {
      yield* Effect.tryPromise(() => mkdir(dirname(filename), { recursive: true }))
    }
    const context = yield* Layer.build(
      // Waiting blocks the event loop, and a skipped cache access only costs time.
      SqliteClient.layer({ filename, busyTimeout: "1 second" }),
    )
    const sql = Context.get(context, SqlClient.SqlClient)
    // Vectors allow conclusions about the source text, so other users must not read them.
    if (filename !== ":memory:") yield* Effect.tryPromise(() => chmod(filename, 0o600))
    yield* sql`PRAGMA synchronous = NORMAL`
    yield* sql`CREATE TABLE IF NOT EXISTS embeddings (
      key TEXT PRIMARY KEY,
      vector BLOB NOT NULL,
      used_day INTEGER NOT NULL
    ) STRICT`
    yield* sql`CREATE INDEX IF NOT EXISTS embeddings_used_day_idx ON embeddings(used_day)`
    return sql
  })

const make = ({ filename, maxBytes = MAX_CACHE_BYTES }: EmbeddingCacheOptions) =>
  Effect.gen(function* () {
    const scope = yield* Scope.Scope
    // Opened on first use, because most queries find a fresh index and never need the cache.
    const database = yield* Effect.cached(
      openDatabase(filename).pipe(
        Effect.catchIf(isDamaged, () =>
          Effect.andThen(removeFiles(filename), openDatabase(filename)),
        ),
        Scope.provide(scope),
      ),
    )
    const today = Effect.map(Clock.currentTimeMillis, (now) => Math.floor(now / DAY_MS))

    const load: EmbeddingCache["Service"]["load"] = (keys) =>
      Effect.gen(function* () {
        if (keys.length === 0) return new Map<string, Uint8Array>()
        const sql = yield* database
        const keyByHash = new Map(keys.map((key) => [contentHash(key), key]))
        const hashes = JSON.stringify([...keyByHash.keys()])
        const rows = yield* SqlSchema.findAll({
          Request: Schema.Void,
          Result: EntryRow,
          execute: () => sql`SELECT key, vector, used_day AS usedDay FROM embeddings
            WHERE key IN (SELECT value FROM json_each(${hashes}))`,
        })(undefined)
        const day = yield* today
        if (rows.some((row) => row.usedDay < day)) {
          yield* sql`UPDATE embeddings SET used_day = ${day}
            WHERE used_day < ${day} AND key IN (SELECT value FROM json_each(${hashes}))`.pipe(
            Effect.ignore,
          )
        }
        return new Map(rows.map((row) => [keyByHash.get(row.key)!, row.vector]))
      }).pipe(Effect.orElseSucceed(() => new Map<string, Uint8Array>()))

    /** Remove the least recently used fifth. SQLite reuses the freed pages for new entries. */
    const evict = (sql: SqlClient.SqlClient) =>
      Effect.gen(function* () {
        const [size] = yield* SqlSchema.findAll({
          Request: Schema.Void,
          Result: CountRow,
          execute: () => sql`SELECT
            (page_count - freelist_count) * page_size AS count
            FROM pragma_page_count, pragma_freelist_count, pragma_page_size`,
        })(undefined)
        if (size!.count <= maxBytes) return
        yield* sql`DELETE FROM embeddings WHERE rowid IN (
          SELECT rowid FROM embeddings ORDER BY used_day, rowid
          LIMIT (SELECT COUNT(*) / 5 + 1 FROM embeddings)
        )`
      })

    const save: EmbeddingCache["Service"]["save"] = (entries) =>
      Effect.gen(function* () {
        if (entries.length === 0) return
        const sql = yield* database
        const day = yield* today
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (const [key, vector] of entries) {
              yield* sql`INSERT OR IGNORE INTO embeddings (key, vector, used_day)
                VALUES (${contentHash(key)}, ${vector}, ${day})`
            }
            yield* evict(sql)
          }),
        )
      }).pipe(Effect.ignore)

    const clear: EmbeddingCache["Service"]["clear"] = Effect.gen(function* () {
      const sql = yield* database
      const [entries] = yield* SqlSchema.findAll({
        Request: Schema.Void,
        Result: CountRow,
        execute: () => sql`SELECT COUNT(*) AS count FROM embeddings`,
      })(undefined)
      yield* sql`DELETE FROM embeddings`
      // Only returns the disk space, and fails while another process uses the cache.
      yield* sql`VACUUM`.pipe(Effect.ignore)
      return entries!.count > 0
    }).pipe(Effect.mapError((cause) => new StoreError({ message: "clear embedding cache", cause })))

    return { load, save, clear }
  })

/** Cache adapter for one explicit database, or an always empty cache for `null`. */
export const embeddingCacheLayer = (
  filename: string | null,
  options: Omit<EmbeddingCacheOptions, "filename"> = {},
) =>
  filename === null
    ? Layer.succeed(EmbeddingCache, {
        load: () => Effect.succeed(new Map()),
        save: () => Effect.void,
        clear: Effect.succeed(false),
      })
    : Layer.effect(EmbeddingCache, make({ filename, ...options }))

/** Production cache shared by all projects of the user. */
export const EmbeddingCacheLive = Layer.unwrap(
  Effect.sync(() => embeddingCacheLayer(embeddingCacheFile())),
)
