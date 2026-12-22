import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"

import { DEFAULT_CONFIG } from "../../../src/domain/config.js"
import { ConfigStore, IndexStore, SparseEmbedder } from "../../../src/domain/ports.js"
import { SparseEmbedderBase } from "../../../src/services/sparse-embedder.js"
import { SqliteIndexStoreBase } from "../../../src/services/sqlite-index-store.js"
import { sqliteIndexDatabaseLayer } from "../../../src/services/sqlite-index-store/client.js"
import { ensureBenchmarkCacheTable } from "./benchmark-cache.js"

const sqliteBenchmarkLayer = (databasePath: string) =>
  Layer.merge(SqliteIndexStoreBase, SparseEmbedderBase).pipe(
    Layer.provideMerge(
      Layer.merge(
        Layer.succeed(ConfigStore, {
          readConfig: Effect.succeed(DEFAULT_CONFIG),
          writeConfig: () => Effect.void,
          configExists: Effect.succeed(true),
        }),
        sqliteIndexDatabaseLayer(databasePath),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  )

/** Run one benchmark operation against production retrieval adapters and a benchmark SQLite index. */
export const withSqliteBenchmarkStore = <A, E>(
  effect: Effect.Effect<A, E, IndexStore | SparseEmbedder | SqlClient.SqlClient>,
  databasePath = ":memory:",
): Effect.Effect<A, E | Error> =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* ensureBenchmarkCacheTable(sql)
      return yield* effect
    }).pipe(Effect.provide(sqliteBenchmarkLayer(databasePath))),
  )
