import { Effect } from "effect"
import { SqlClient } from "effect/sql"

/**
 * Strips the project root from paths written by versions that stored absolute paths. Rows of an
 * index copied from another directory do not match the prefix; the next refresh replaces them.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  // The scanner joined the native working directory and the file with a forward slash.
  const root = `${process.cwd()}/`
  const jsonRoot = `"file":${JSON.stringify(root).slice(0, -1)}`

  yield* sql`UPDATE files SET file = substr(file, length(${root}) + 1)
    WHERE substr(file, 1, length(${root})) = ${root}`
  yield* sql`UPDATE chunks SET file = substr(file, length(${root}) + 1)
    WHERE substr(file, 1, length(${root})) = ${root}`
  yield* sql`UPDATE index_meta SET diagnostics = replace(diagnostics, ${jsonRoot}, ${'"file":"'})`
})
