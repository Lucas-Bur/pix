import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/** Rows of pix versions that do not know this column get 0, so a newer pix builds their index again. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE index_meta
    ADD COLUMN content_version INTEGER NOT NULL DEFAULT 0`
})
