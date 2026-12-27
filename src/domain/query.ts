import { Schema } from "effect"

import { MissingParserSchema } from "./diagnostics.js"
import { ChunkValidationErrorSchema } from "./errors.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "./numeric.js"
import { ExcludedRepositoriesSchema } from "./repositories.js"
import { ChannelScoresSchema, RankingWeightsSchema } from "./retrieval.js"

const Int = Schema.Int

/** Defaults shared by every query transport. */
export const QUERY_DEFAULTS = {
  top: 5,
  contextLines: 0,
  ignorePath: [] as readonly string[],
  onlyPath: [] as readonly string[],
  groupByFile: true,
  noContent: false,
} as const

/** Transport-independent retrieval options. Runtime output controls are excluded. */
export const QueryOptionsSchema = Schema.Struct({
  top: Schema.optional(
    Int.pipe(
      Schema.annotate({
        description: "Maximum number of files to return, from 1 to 100 (default: 5).",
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
      Schema.annotate({
        description:
          "Gitignore-style patterns to leave out, such as *.test.* when tests hide the code.",
      }),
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
      Schema.annotate({ description: "Maximum number of characters of all results together." }),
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
})

/** Projects to search, saved with other options. */
const savedRoots = Schema.Array(Schema.String).pipe(
  Schema.annotate({
    description:
      "Projects to search: directories relative to the project, names of indexed projects, or DIRECTORY/* for all Git repositories in a directory. Include . to search the project itself as well.",
  }),
)

/** Query options that may be saved in an alias. */
export const SavedQueryOptionsSchema = Schema.Struct({
  roots: Schema.optional(savedRoots),
  ...QueryOptionsSchema.fields,
})

/** Query options saved in an alias. */
export type SavedQueryOptions = typeof SavedQueryOptionsSchema.Type

/** Query request accepted by application and protocol adapters. */
export const QueryRequestSchema = Schema.Struct({
  query: Schema.String.pipe(
    Schema.annotate({
      description:
        "What to find, in one text: the question as a sentence, then 3 to 8 keywords as they may appear in the code or document, and a likely function, class, or setting name in backticks. A wrong guess does little harm. Example: Where are expired sessions removed? session cleanup expire delete store `removeExpiredSessions`",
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

/** What a caller asks for, before the options of its alias and of the default one are applied. */
export interface QueryInput extends SavedQueryOptions {
  /** Missing when the alias brings its search text. */
  readonly query?: string | undefined
  /** Saved alias whose options apply unless the caller sets them. */
  readonly alias?: string | undefined
}

const LineRangeSchema = Schema.Struct({ startLine: Schema.Finite, endLine: Schema.Finite })

/** Inclusive 1-based line range. */
export type LineRange = typeof LineRangeSchema.Type

/** Page of a PDF. Lines keep their meaning for all other files, so existing clients still work. */
const page = Schema.optional(
  Schema.Finite.pipe(
    Schema.annotate({
      description:
        "Page of a PDF, starting at 1. Open the PDF at this page. The lines of a result with a page count its extracted text and do not exist in the file.",
    }),
  ),
)

const EnclosingDeclarationSchema = Schema.Struct({
  name: Schema.String,
  ...LineRangeSchema.fields,
})

/** Named declaration around a result, including the comments and decorators in front of it. */
export type EnclosingDeclaration = typeof EnclosingDeclarationSchema.Type

const QueryResultSchema = Schema.Struct({
  rank: PositiveIntSchema.pipe(
    Schema.annotate({
      description: "1-based position. The only field that defines the result order.",
    }),
  ),
  score: Schema.Finite.pipe(
    Schema.annotate({
      description:
        "Similarity of this text to the query, 0 to 1. Order by rank instead, which also counts names and words. Roughly comparable between queries with the same embedding model. Does not say whether the text answers the query.",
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
  page,
  ...LineRangeSchema.fields,
  within: Schema.optional(
    EnclosingDeclarationSchema.pipe(
      Schema.annotate({
        description:
          "Declaration of which this result is only a part. Read its lines for the rest.",
      }),
    ),
  ),
  otherRanges: Schema.optional(
    Schema.Array(Schema.Struct({ page, ...LineRangeSchema.fields })).pipe(
      Schema.annotate({
        description: "Further matches in the same file, best first. Their text is not included.",
      }),
    ),
  ),
  text: Schema.Union([Schema.String, Schema.Null]).pipe(
    Schema.annotate({ description: "Source text, or null when only metadata was requested." }),
  ),
  contextBefore: Schema.Union([Schema.String, Schema.Null]),
  contextAfter: Schema.Union([Schema.String, Schema.Null]),
})

/** Fields of a result, shared with other searches. */
export const QueryResultFields = QueryResultSchema.fields

/** Result with the raw channel scores and path weight that `mergeProjects` needs to rank it again. */
const ProjectQueryResultSchema = Schema.Struct({
  ...QueryResultSchema.fields,
  channels: ChannelScoresSchema,
  /** Factor that counts for the rank and not for `score`. */
  pathWeight: Schema.Finite,
})

/** Result of one project with the raw scores that make it comparable to other projects. */
export type ProjectSearchResult = typeof ProjectQueryResultSchema.Type

const QueryIndexRefreshSchema = Schema.Struct({
  kind: Schema.Literals(["full", "incremental", "none"]),
  processedFiles: Schema.Finite,
  reusedFiles: Schema.Finite,
  cacheHits: Schema.Finite,
  cacheMisses: Schema.Finite,
})

const QueryWarningSchema = Schema.Union([
  Schema.TaggedStruct("TopKClamped", {
    requested: Schema.Finite,
    applied: Schema.Finite,
  }),
  Schema.TaggedStruct("TextTruncated", {
    maxCharacters: Schema.Finite,
    omittedResults: Schema.Finite,
  }).annotate({
    description:
      "The response reached maxCharacters. The last result can lack context lines or the end of its text, and omittedResults further results are missing. Search without source text to get all locations.",
  }),
  Schema.TaggedStruct("ParsersMissing", {
    parsers: Schema.Array(MissingParserSchema),
  }).annotate({
    description:
      "Files of these languages were indexed along lines instead of functions and classes, and PDFs were not indexed at all. To change that, run `pix parser add NAME` in a shell.",
  }),
])

/** Notice that a response differs from what the caller asked for. */
export type QueryWarning = typeof QueryWarningSchema.Type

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

const {
  text: _,
  contextBefore: _before,
  contextAfter: _after,
  ...location
} = QueryResultSchema.fields

/** Response as CLI and MCP print it. Leaves out everything without a value. */
export const QueryOutputSchema = Schema.Struct({
  ...QueryResponseSchema.fields,
  results: Schema.Array(
    Schema.Struct({
      ...location,
      text: Schema.optionalKey(Schema.String),
      contextBefore: Schema.optionalKey(Schema.String),
      contextAfter: Schema.optionalKey(Schema.String),
    }),
  ),
  validationErrors: Schema.optionalKey(Schema.Array(ChunkValidationErrorSchema)),
  warnings: Schema.optionalKey(Schema.Array(QueryWarningSchema)),
})

/** Response as CLI and MCP print it. */
export type QueryOutput = typeof QueryOutputSchema.Type

/** Response of one project, with the data needed to merge it with others. */
export const ProjectQueryResponseSchema = Schema.Struct({
  ...QueryResponseSchema.fields,
  root: Schema.String,
  /** Configured name and full identity of the Dense model. */
  dense: Schema.Struct({ model: Schema.String, identity: Schema.String }),
  /** Weights of the rankings for this query. Missing when no ranking had a result. */
  weights: Schema.optional(RankingWeightsSchema),
  results: Schema.Array(ProjectQueryResultSchema),
})

/** Response of one project, with the data needed to merge it with others. */
export type ProjectQueryResponse = typeof ProjectQueryResponseSchema.Type

/** Apply defaults shared by CLI, aliases, and MCP. */
export const normalizeQueryRequest = (request: QueryRequest) => ({
  query: request.query,
  top: request.top ?? QUERY_DEFAULTS.top,
  contextLines: request.contextLines ?? QUERY_DEFAULTS.contextLines,
  ignorePath: request.ignorePath ?? QUERY_DEFAULTS.ignorePath,
  onlyPath: request.onlyPath ?? QUERY_DEFAULTS.onlyPath,
  maxCharacters: request.maxCharacters,
  groupByFile: request.groupByFile ?? QUERY_DEFAULTS.groupByFile,
  noContent: request.noContent ?? QUERY_DEFAULTS.noContent,
})

/** Leave out options without a value. Flags that may be repeated are an empty list when not used. */
export const givenOptions = (options: SavedQueryOptions): SavedQueryOptions =>
  Object.fromEntries(
    Object.entries(options).filter(
      ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
    ),
  )
