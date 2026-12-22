import { Schema } from "effect"

import { QueryRequestSchema, SavedQueryOptionsSchema, type SavedQueryOptions } from "./query.js"

/** Options persisted with a saved query alias. */
export type QueryAliasOptions = SavedQueryOptions

/** Alias entry keyed by alias name. */
const QueryAliasEntrySchema = Schema.Struct({
  /** Missing when each run brings its own search text. */
  query: Schema.optionalKey(Schema.String),
  options: SavedQueryOptionsSchema,
})

/** Structured saved alias shared by CLI and MCP. */
export const QueryAliasSchema = Schema.Struct({
  name: Schema.String,
  ...QueryAliasEntrySchema.fields,
})

/** Request for creating or replacing a saved query alias. */
export const AliasAddRequestSchema = Schema.Struct({
  name: Schema.String.pipe(
    Schema.annotate({ description: "Alias name used to address this saved query later." }),
  ),
  query: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({
        description:
          "Fixed natural-language query. Omit it to save only the options and pass a query to each alias_run.",
      }),
    ),
  ),
  ...SavedQueryOptionsSchema.fields,
})

/** Decoded alias add request. */
export type AliasAddRequest = typeof AliasAddRequestSchema.Type

/** Request identifying one saved alias. */
export const AliasNameRequestSchema = Schema.Struct({
  name: Schema.String.pipe(Schema.annotate({ description: "Name of the saved alias." })),
})

/** Result returned after removing a saved alias. */
export const AliasRemoveResponseSchema = Schema.Struct({ removed: Schema.String })

const { query, ...overrides } = QueryRequestSchema.fields

/** Request for running a saved alias with optional query overrides. */
export const AliasRunRequestSchema = Schema.Struct({
  aliasName: Schema.String.pipe(
    Schema.annotate({ description: "Name of the saved alias to execute." }),
  ),
  query: Schema.optional(
    query.pipe(
      Schema.annotate({
        description: "Search text for this run. Required when the alias has no saved query.",
      }),
    ),
  ),
  ...overrides,
})

/** Decoded alias run request. */
export type AliasRunRequest = typeof AliasRunRequestSchema.Type

/** A saved query-only preset. */
export type QueryAlias = typeof QueryAliasSchema.Type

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
