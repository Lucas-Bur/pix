import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/** One Dense vector per file. The hash is that of the embedded text, which contains the path. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE file_vectors (
    file TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    embedding BLOB NOT NULL
  ) STRICT`
})
