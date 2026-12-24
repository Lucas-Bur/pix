import { randomUUID } from "node:crypto"

import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, Effect, Exit, Layer, Option, Path, Schema, Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import { fitsContract, type IndexContract } from "../../domain/index-data.js"
import type { SparseContract } from "../../domain/sparse.js"
import { contentHash } from "../../lib/content-hash.js"
import { findLinkedWorktree, findMainCheckout, type RepositoryLocation } from "../worktree.js"
import { readonlyIndexDatabaseLayer } from "./client.js"
import { INDEX_SCHEMA_VERSION } from "./migrations.js"
import { makeIndexReader, type IndexReader } from "./reader.js"
import type { FileObservationRow, IndexMetaRow } from "./schema.js"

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
  readonly acquire: (contract: IndexContract) => Effect.Effect<Option.Option<BaseIndex>>
  /** Offer the complete index of this worktree as base when the repository has none. */
  readonly publish: (sql: SqlClient.SqlClient, contract: IndexContract) => Effect.Effect<void>
  /**
   * Forget the base of this project. The main checkout also deletes the one for new worktrees, and
   * worktrees that already use it keep their link.
   */
  readonly clear: Effect.Effect<void>
}

/** Base indexes turned off. */
export const noBaseIndexes: BaseIndexes = {
  open: () => Effect.succeedNone,
  acquire: () => Effect.succeedNone,
  publish: () => Effect.void,
  clear: Effect.void,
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

/** What decides about the chunks of each file: its content, and the parser that was missing. */
const fileStates = (
  { diagnostics }: Pick<IndexMetaRow, "diagnostics">,
  files: readonly FileObservationRow[],
): ReadonlyMap<string, string> => {
  const missing = new Map(
    diagnostics.flatMap(({ file, parser }) => (parser ? [[file, parser] as const] : [])),
  )
  return new Map(
    files.map(({ file, contentHash }) => [file, `${contentHash} ${missing.get(file) ?? ""}`]),
  )
}

const changedShare = (
  main: ReadonlyMap<string, string>,
  base: ReadonlyMap<string, string>,
): number => {
  const changed = [...main].filter(([file, state]) => base.get(file) !== state).length
  return changed / Math.max(1, main.size)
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

    const services = Context.make(FileSystem, fs).pipe(Context.add(Path.Path, path))
    const withSharedBase = <A extends RepositoryLocation>(found: A) => ({
      ...found,
      sharedBase: path.join(
        found.commonDirectory,
        "pix",
        `base-${contentHash(found.projectPath).slice(0, 12)}.db`,
      ),
    })
    const worktree = yield* findLinkedWorktree(directory).pipe(
      Effect.map(Option.map(withSharedBase)),
      Effect.provide(services),
      Effect.cached,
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
    const refreshShared = (sharedBase: string, mainProject: string, contract: IndexContract) =>
      Effect.gen(function* () {
        const main = yield* openDatabase(path.join(mainProject, ".pix", "index.db"))
        if (!fitsContract(main, contract)) return
        const mainFiles = yield* main.reader.selectFileObservations(undefined)
        if (mainFiles.length === 0) return
        const isCurrent = yield* Effect.gen(function* () {
          const base = yield* openBase(sharedBase)
          const baseFiles = yield* base.reader.selectFileObservations(undefined)
          return (
            fitsContract(base, contract) &&
            changedShare(fileStates(main.meta, mainFiles), fileStates(base.meta, baseFiles)) <=
              MAX_CHANGED_FILES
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

    const acquire: BaseIndexes["acquire"] = (contract) =>
      Effect.gen(function* () {
        const { sharedBase, mainProject } = yield* Effect.flatMap(worktree, Effect.fromOption)
        if (mainProject !== undefined) yield* refreshShared(sharedBase, mainProject, contract)
        const shared = yield* Effect.scoped(openBase(sharedBase))
        if (!fitsContract(shared, contract)) return Option.none()
        yield* linkShared(sharedBase)
        return Option.some(yield* openOwn)
      }).pipe(Effect.orElseSucceed(() => Option.none()))

    const publish: BaseIndexes["publish"] = (sql, contract) =>
      Effect.gen(function* () {
        const { sharedBase } = yield* Effect.flatMap(worktree, Effect.fromOption)
        const existing = yield* Effect.option(Effect.scoped(openBase(sharedBase)))
        if (Option.exists(existing, (base) => fitsContract(base, contract))) return
        yield* createBase(sql, sharedBase)
      }).pipe(Effect.ignore)

    const clear = Effect.gen(function* () {
      yield* close
      yield* fs.remove(ownLink, { force: true })
      const main = yield* Effect.flatMap(
        Effect.provide(findMainCheckout(directory), services),
        Effect.fromOption,
      )
      yield* fs.remove(withSharedBase(main).sharedBase, { force: true })
    }).pipe(Effect.ignore)

    return { open, acquire, publish, clear } satisfies BaseIndexes
  })
