import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/**
 * Chunks of a PDF have a page. The text of a PDF is not in its file, so the index keeps it for
 * showing results.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE chunks ADD COLUMN page INTEGER`
  yield* sql`CREATE TABLE document_texts (
    file TEXT PRIMARY KEY,
    text TEXT NOT NULL
  ) STRICT`
})
