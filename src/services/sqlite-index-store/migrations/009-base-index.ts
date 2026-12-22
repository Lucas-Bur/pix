import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/**
 * Lets the index of a worktree refer to chunks of a shared base index. `base_ref` names the base
 * and keeps the totals of the complete index. `base_chunks` maps ordinals of this index to the
 * base.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE base_ref (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    base_id TEXT NOT NULL,
    chunks INTEGER NOT NULL,
    files INTEGER NOT NULL,
    total_lines INTEGER NOT NULL,
    byte_size INTEGER NOT NULL
  ) STRICT`
  yield* sql`CREATE TABLE base_chunks (
    ordinal INTEGER PRIMARY KEY,
    base_ordinal INTEGER NOT NULL
  ) STRICT`
})
