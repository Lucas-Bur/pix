import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`ALTER TABLE index_meta
    ADD COLUMN devices TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(devices))`
})
