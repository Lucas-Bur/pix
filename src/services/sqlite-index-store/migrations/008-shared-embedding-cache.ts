import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/** Displaced embeddings now live in the per-user cache that all projects share. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DROP TABLE embedding_cache`
  yield* sql`DROP TABLE sparse_embedding_cache`
})
