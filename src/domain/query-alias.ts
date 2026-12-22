import { Schema } from "effect"

import { SavedQueryOptionsSchema } from "./query.js"

/** Alias entry keyed by alias name. */
const QueryAliasEntrySchema = Schema.Struct({
  /** Missing when each run brings its own search text. */
  query: Schema.optionalKey(Schema.String),
  options: SavedQueryOptionsSchema,
})

/** A saved query-only preset. */
export type QueryAlias = { readonly name: string } & typeof QueryAliasEntrySchema.Type

/**
 * On-disk query alias registry stored as `.pix/aliases.json`. The file keeps its original
 * `queryText` key so aliases saved by earlier versions stay readable.
 */
export const QueryAliasRegistrySchema = Schema.Record(
  Schema.String,
  QueryAliasEntrySchema.pipe(Schema.encodeKeys({ query: "queryText" })),
)

/** On-disk query alias registry stored as `.pix/aliases.json`. */
export type QueryAliasRegistry = typeof QueryAliasRegistrySchema.Type

/** Empty alias registry for projects with no saved aliases yet. */
export const EMPTY_QUERY_ALIAS_REGISTRY: QueryAliasRegistry = {}

/** Alias whose options apply to every query of the project that does not set them itself. */
export const DEFAULT_ALIAS = "default"
