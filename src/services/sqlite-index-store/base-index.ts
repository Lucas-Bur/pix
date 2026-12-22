import { randomUUID } from "node:crypto"

import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, Effect, Exit, Layer, Option, Path, Schema, Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import type { SparseContract } from "../../domain/sparse.js"
import { contentHash } from "../../lib/content-hash.js"
import { findLinkedWorktree } from "../worktree.js"
import { readonlyIndexDatabaseLayer } from "./client.js"
import { INDEX_SCHEMA_VERSION } from "./migrations.js"
import { makeIndexReader, type IndexReader } from "./reader.js"
import type { FileManifestRow, IndexMetaRow } from "./schema.js"

/** Share of files that may differ from the main checkout before new worktrees get a new base. */
const MAX_CHANGED_FILES = 0.1

const VersionRow = Schema.Struct({ version: Schema.Finite })
const InfoRow = Schema.Struct({ id: Schema.String })

/** Complete, unchanging index that several worktrees share. */
export interface BaseIndex {
  readonly id: string
  readonly reader: IndexReader
  readonly meta: IndexMetaRow
  readonly sparseContract: SparseContract
}

/** Access to base indexes. They only save space and time, so no operation fails. */
export interface BaseIndexes {
  /** Open the base this project already uses. */
  readonly open: (id: string) => Effect.Effect<Option.Option<BaseIndex>>
  /** Select a base for a worktree without an index, and create it from the main checkout if needed. */
  readonly acquire: (model: string) => Effect.Effect<Option.Option<BaseIndex>>
  /** Offer the complete index of this worktree as base when the repository has none. */
  readonly publish: (sql: SqlClient.SqlClient, model: string) => Effect.Effect<void>
}

/** Base indexes turned off. */
export const noBaseIndexes: BaseIndexes = {
  open: () => Effect.succeedNone,
  acquire: () => Effect.succeedNone,
  publish: () => Effect.void,
}

/** Open an index of another checkout or a base. Fails when this version cannot read it. */
const openDatabase = (filename: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(readonlyIndexDatabaseLayer(filename))
    const sql = Context.get(context, SqlClient.SqlClient)
    const { version } = yield* SqlSchema.findOne({
      Request: Schema.Void,
      Result: VersionRow,
      execute: () => sql`SELECT MAX(migration_id) AS version FROM pix_migrations`,
    })(undefined)
    if (version !== INDEX_SCHEMA_VERSION) return yield* Effect.fail("other schema version")
    const reader = makeIndexReader(sql)
    const meta = yield* Effect.flatMap(reader.selectMeta(undefined), Effect.fromOption)
    const { id: _id, ...sparseContract } = yield* Effect.flatMap(
      reader.selectSparseMeta(undefined),
      Effect.fromOption,
    )
    return { sql, reader, meta, sparseContract }
  })

const openBase = (filename: string) =>
  Effect.gen(function* () {
    const { sql, ...index } = yield* openDatabase(filename)
    const { id } = yield* SqlSchema.findOne({
      Request: Schema.Void,
      Result: InfoRow,
      execute: () => sql`SELECT id FROM base_info`,
    })(undefined)
    return { ...index, id }
  })

const changedShare = (
  main: readonly FileManifestRow[],
  base: readonly FileManifestRow[],
): number => {
  const known = new Map(base.map((file) => [file.file, file.contentHash]))
  const changed = main.filter((file) => known.get(file.file) !== file.contentHash).length
  return changed / Math.max(1, main.length)
}

/** Base indexes for the project in `directory`. Outside of linked worktrees nothing is shared. */
export const makeBaseIndexes = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const scope = yield* Scope.Scope
    // A link of its own keeps the base alive for this worktree when the repository replaces it. The
    // file system frees the space with the last link, so there is nothing to clean up.
    const ownLink = path.join(directory, ".pix", "base.db")
    let opened: { readonly base: BaseIndex; readonly scope: Scope.Closeable } | undefined

    const worktree = yield* Effect.cached(
      Effect.map(
        findLinkedWorktree(directory).pipe(
          Effect.provideService(FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
        Option.map((found) => ({
          ...found,
          sharedBase: path.join(
            found.commonDirectory,
            "pix",
            `base-${contentHash(found.projectPath).slice(0, 12)}.db`,
          ),
        })),
      ),
    )

    const close = Effect.suspend(() => {
      const previous = opened
      opened = undefined
      return previous ? Scope.close(previous.scope, Exit.void) : Effect.void
    })

    const openOwn = Effect.gen(function* () {
      yield* close
      const child = yield* Scope.fork(scope)
      const base = yield* openBase(ownLink).pipe(
        Scope.provide(child),
        Effect.onError(() => Scope.close(child, Exit.void)),
      )
      opened = { base, scope: child }
      return base
    })

    const open: BaseIndexes["open"] = (id) =>
      Effect.gen(function* () {
        const base = opened?.base.id === id ? opened.base : yield* openOwn
        return base.id === id ? Option.some(base) : Option.none()
      }).pipe(Effect.orElseSucceed(() => Option.none()))

    /** Write a compact copy of a complete index and give it an identity. */
    const createBase = (sql: SqlClient.SqlClient, target: string) => {
      const temporary = `${target}.${randomUUID()}`
      return Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(target), { recursive: true })
        yield* sql`VACUUM INTO ${temporary}`
        yield* Effect.gen(function* () {
          const copy = yield* SqlClient.SqlClient
          yield* copy`CREATE TABLE base_info (id TEXT NOT NULL) STRICT`
          yield* copy`INSERT INTO base_info (id) VALUES (${randomUUID()})`
        }).pipe(Effect.provide(SqliteClient.layer({ filename: temporary, disableWAL: true })))
        yield* fs.rename(temporary, target)
      }).pipe(Effect.ensuring(Effect.ignore(fs.remove(temporary, { force: true }))))
    }

    /** Update the base of the repository from the main checkout when it is missing or outdated. */
    const refreshShared = (sharedBase: string, mainProject: string, model: string) =>
      Effect.gen(function* () {
        const main = yield* openDatabase(path.join(mainProject, ".pix", "index.db"))
        if (main.meta.model !== model) return
        const mainFiles = yield* main.reader.selectFiles(undefined)
        if (mainFiles.length === 0) return
        const isCurrent = yield* Effect.gen(function* () {
          const base = yield* openBase(sharedBase)
          const baseFiles = yield* base.reader.selectFiles(undefined)
          return (
            base.meta.model === model && changedShare(mainFiles, baseFiles) <= MAX_CHANGED_FILES
          )
        }).pipe(
          Effect.scoped,
          Effect.orElseSucceed(() => false),
        )
        if (!isCurrent) yield* createBase(main.sql, sharedBase)
      }).pipe(Effect.scoped, Effect.ignore)

    const linkShared = (sharedBase: string) => {
      const temporary = `${ownLink}.${randomUUID()}`
      return Effect.gen(function* () {
        yield* close
        yield* fs.makeDirectory(path.dirname(ownLink), { recursive: true })
        // Another volume cannot hold the link. A copy still saves the time for indexing.
        yield* fs
          .link(sharedBase, temporary)
          .pipe(Effect.catch(() => fs.copyFile(sharedBase, temporary)))
        yield* fs.rename(temporary, ownLink)
      }).pipe(Effect.ensuring(Effect.ignore(fs.remove(temporary, { force: true }))))
    }

    const acquire: BaseIndexes["acquire"] = (model) =>
      Effect.gen(function* () {
        const { sharedBase, mainProject } = yield* Effect.flatMap(worktree, Effect.fromOption)
        if (mainProject !== undefined) yield* refreshShared(sharedBase, mainProject, model)
        const shared = yield* Effect.scoped(openBase(sharedBase))
        if (shared.meta.model !== model) return Option.none()
        yield* linkShared(sharedBase)
        return Option.some(yield* openOwn)
      }).pipe(Effect.orElseSucceed(() => Option.none()))

    const publish: BaseIndexes["publish"] = (sql, model) =>
      Effect.gen(function* () {
        const { sharedBase } = yield* Effect.flatMap(worktree, Effect.fromOption)
        const existing = yield* Effect.option(Effect.scoped(openBase(sharedBase)))
        if (Option.isSome(existing) && existing.value.meta.model === model) return
        yield* createBase(sql, sharedBase)
      }).pipe(Effect.ignore)

    return { open, acquire, publish } satisfies BaseIndexes
  })
