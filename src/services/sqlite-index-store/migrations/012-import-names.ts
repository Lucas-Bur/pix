import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/**
 * Stores what each file imports, and the names under which files are imported. Existing indexes get
 * no names here. Their content version is outdated, so the next refresh reads all files again.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE files ADD COLUMN module_json TEXT NOT NULL
    DEFAULT '{"imports":[]}' CHECK (json_valid(module_json))`
  yield* sql`ALTER TABLE retrieval_indexes ADD COLUMN import_names_json TEXT NOT NULL
    DEFAULT '{"files":[],"names":{"avgChunkLength":0,"chunkLengths":[],"docFreqs":{},"chunkTfs":{}}}'
    CHECK (json_valid(import_names_json))`
})
