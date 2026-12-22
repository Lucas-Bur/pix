import { Schema } from "effect"

import { ChunkValidationErrorSchema } from "./errors.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "./numeric.js"
import { ExcludedRepositoriesSchema } from "./repositories.js"
import {
  ChannelScoresSchema,
  ProductionProfileNameSchema,
  type ProductionProfileName,
} from "./retrieval.js"

const Int = Schema.Int

/** Defaults shared by every query transport. */
export const QUERY_DEFAULTS = {
  top: 5,
  contextLines: 0,
  ignorePath: [] as readonly string[],
  onlyPath: [] as readonly string[],
  groupByFile: true,
  noContent: false,
  profile: "compatibility" as const,
} as const

/** Transport-independent retrieval options. Runtime output controls are excluded. */
export const QueryOptionsSchema = Schema.Struct({
  top: Schema.optional(
    Int.pipe(
      Schema.annotate({
        description:
          "Maximum number of results to return, from 1 to 100: files, or source chunks when groupByFile is false.",
      }),
    ),
  ),
  contextLines: Schema.optional(
    NonNegativeIntSchema.pipe(
      Schema.annotate({
        description: "Number of source lines to include before and after each result.",
      }),
    ),
  ),
  ignorePath: Schema.optional(
    Schema.Array(Schema.String).pipe(
      Schema.annotate({ description: "Gitignore-style paths to exclude from the search." }),
    ),
  ),
  onlyPath: Schema.optional(
    Schema.Array(Schema.String).pipe(
      Schema.annotate({
        description:
          "Gitignore-style patterns such as *.md. Only matching files are refreshed and searched.",
      }),
    ),
  ),
  maxCharacters: Schema.optional(
    PositiveIntSchema.pipe(
      Schema.annotate({ description: "Maximum number of characters in the complete response." }),
    ),
  ),
  groupByFile: Schema.optional(
    Schema.Boolean.pipe(
      Schema.annotate({
        description:
          "Return each file once with its best chunk and list further matches as line ranges (default: true).",
      }),
    ),
  ),
  noContent: Schema.optional(
    Schema.Boolean.pipe(
      Schema.annotate({
        description:
          "Return file and line metadata without loading source text for display. An enabled reranker can still read candidate chunks.",
      }),
    ),
  ),
  profile: Schema.optional(
    ProductionProfileNameSchema.pipe(
      Schema.annotate({
        description: "Explicit production retrieval profile; defaults to compatibility.",
      }),
    ),
  ),
})

/** Projects to search, saved with other options. */
const savedRoots = Schema.Array(Schema.String).pipe(
  Schema.annotate({
    description:
      "Projects to search: directories relative to the project, names of indexed projects, or DIRECTORY/* for all Git repositories in a directory. Include . to search the project itself as well.",
  }),
)

/** Query options that may be saved in an alias or as defaults of a project. */
export const SavedQueryOptionsSchema = Schema.Struct({
  roots: Schema.optional(savedRoots),
  ...QueryOptionsSchema.fields,
})

/** Query options saved in an alias or as defaults of a project. */
export type SavedQueryOptions = typeof SavedQueryOptionsSchema.Type

/** Query request accepted by application and protocol adapters. */
export const QueryRequestSchema = Schema.Struct({
  query: Schema.String.pipe(
    Schema.annotate({
      description:
        "Natural-language description of the code or documentation to locate. Use concepts when the exact file or symbol is unknown.",
    }),
  ),
  roots: Schema.optional(
    Schema.Array(Schema.String).pipe(
      Schema.annotate({
        description:
          "Projects to search together: directories, relative to the start directory of the server, DIRECTORY/* for all Git repositories in a directory, or names of indexed projects. Without roots, pix searches the default projects of the current one, or only the current one if it has no defaults. Pass . to search only the current one. A directory inside a project limits the search to it. A new project is indexed first.",
      }),
    ),
  ),
  ...QueryOptionsSchema.fields,
})

/** Decoded transport-independent query request. */
export type QueryRequest = typeof QueryRequestSchema.Type

const QueryResultSchema = Schema.Struct({
  rank: PositiveIntSchema.pipe(
    Schema.annotate({
      description: "1-based position. The only field that defines the result order.",
    }),
  ),
  score: Schema.Finite.pipe(
    Schema.annotate({
      description:
        "Fused retrieval score, roughly 0 to 1. Defines the order unless rerankScore is present.",
    }),
  ),
  rerankScore: Schema.optional(
    Schema.Finite.pipe(
      Schema.annotate({
        description:
          "Reranker score that placed this result. Model-specific scale, comparable only within one response.",
      }),
    ),
  ),
  root: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({
        description: "Project that contains the file. Only present when several were searched.",
      }),
    ),
  ),
  file: Schema.String,
  startLine: Schema.Finite,
  endLine: Schema.Finite,
  otherRanges: Schema.optional(
    Schema.Array(Schema.Struct({ startLine: Schema.Finite, endLine: Schema.Finite })).pipe(
      Schema.annotate({
        description: "Further matches in the same file, best first. Their text is not included.",
      }),
    ),
  ),
  text: Schema.Union([Schema.String, Schema.Null]),
  contextBefore: Schema.Union([Schema.String, Schema.Null]),
  contextAfter: Schema.Union([Schema.String, Schema.Null]),
})

/** Result with the raw channel scores that make it comparable to results of other projects. */
const ProjectQueryResultSchema = Schema.Struct({
  ...QueryResultSchema.fields,
  channels: ChannelScoresSchema,
})

const QueryIndexRefreshSchema = Schema.Struct({
  kind: Schema.Literals(["full", "incremental", "none"]),
  processedFiles: Schema.Finite,
  reusedFiles: Schema.Finite,
  cacheHits: Schema.Finite,
  cacheMisses: Schema.Finite,
})

const QueryWarningSchema = Schema.TaggedStruct("TopKClamped", {
  requested: Schema.Finite,
  applied: Schema.Finite,
})

/** Structured response shared by CLI and MCP query adapters. */
export const QueryResponseSchema = Schema.Struct({
  root: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({
        description:
          "Absolute path of the searched project. Every file is relative to it. Missing when several projects were searched, because each result has its own root then.",
      }),
    ),
  ),
  excludedRepositories: Schema.optional(
    Schema.Array(ExcludedRepositoriesSchema).pipe(
      Schema.annotate({
        description:
          "Git repositories inside root that were not searched, because Git ignores them. To search one, pass directory/name in roots.",
      }),
    ),
  ),
  indexRefresh: QueryIndexRefreshSchema,
  results: Schema.Array(QueryResultSchema),
  validationErrors: Schema.Array(ChunkValidationErrorSchema),
  warnings: Schema.Array(QueryWarningSchema),
})

/** Structured response returned by the shared query application API. */
export type QueryResponse = typeof QueryResponseSchema.Type

/** Response of one project, with the data needed to merge it with others. */
export const ProjectQueryResponseSchema = Schema.Struct({
  ...QueryResponseSchema.fields,
  root: Schema.String,
  /** Configured name and full identity of the Dense model. */
  dense: Schema.Struct({ model: Schema.String, identity: Schema.String }),
  results: Schema.Array(ProjectQueryResultSchema),
})

/** Response of one project, with the data needed to merge it with others. */
export type ProjectQueryResponse = typeof ProjectQueryResponseSchema.Type

/** Query request after shared defaults have been applied. */
export interface NormalizedQueryRequest {
  readonly query: string
  readonly top: number
  readonly contextLines: number
  readonly ignorePath: readonly string[]
  readonly onlyPath: readonly string[]
  readonly maxCharacters: number | undefined
  readonly groupByFile: boolean
  readonly noContent: boolean
  readonly profile: ProductionProfileName
}

/** Apply defaults shared by CLI, aliases, and MCP. */
export const normalizeQueryRequest = (request: QueryRequest): NormalizedQueryRequest => ({
  query: request.query,
  top: request.top ?? QUERY_DEFAULTS.top,
  contextLines: request.contextLines ?? QUERY_DEFAULTS.contextLines,
  ignorePath: request.ignorePath ?? QUERY_DEFAULTS.ignorePath,
  onlyPath: request.onlyPath ?? QUERY_DEFAULTS.onlyPath,
  maxCharacters: request.maxCharacters,
  groupByFile: request.groupByFile ?? QUERY_DEFAULTS.groupByFile,
  noContent: request.noContent ?? QUERY_DEFAULTS.noContent,
  profile: request.profile ?? QUERY_DEFAULTS.profile,
})
