import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/** Vectors are always stored as Float32. The model identity names the quantized weights. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE index_meta DROP COLUMN dtype`
})
