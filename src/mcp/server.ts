import { Effect, Layer, Logger, Schema, Semaphore } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import * as McpProtocol from "effect/ai/McpProtocol"

import { GetStatus } from "../application/get-status.js"
import { IndexProject } from "../application/index-project.js"
import { addAlias, listAliases, removeAlias, runAlias } from "../application/query-aliases.js"
import { QueryProject } from "../application/query-project.js"
import { runIndex } from "../application/run-index.js"
import { runQuery } from "../application/run-query.js"
import { IndexRequestSchema, IndexResponseSchema } from "../domain/index.js"
import { ConfigStore, ProjectRegistry, ProjectSearch, QueryAliasStore } from "../domain/ports.js"
import { RegisteredProjectSchema } from "../domain/project.js"
import {
  AliasAddRequestSchema,
  AliasNameRequestSchema,
  AliasRemoveResponseSchema,
  AliasRunRequestSchema,
  QueryAliasSchema,
} from "../domain/query-alias.js"
import { QueryRequestSchema, QueryResponseSchema } from "../domain/query.js"
import { StatusResultSchema } from "../domain/status.js"
import { errorText, formatError } from "../lib/errors/error-format.js"
import { withProgress } from "./progress.js"

const QueryTool = Tool.make("query", {
  description:
    "Semantic discovery search for the current repository and its default projects, or for other projects named in roots. Use this first when exploring an unfamiliar codebase or locating files related to a concept in natural language. Start with noContent=true and a small top value, then inspect the returned files at startLine-endLine and otherRanges for exact source. Five results with text take about 2,000 tokens, without text about 200. The index in .pix is refreshed first, source files are never changed. Do not use this for exact identifier or literal-string lookup when the name is already known.",
  parameters: QueryRequestSchema,
  success: QueryResponseSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Semantic Repository Discovery")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const ProjectListTool = Tool.make("project_list", {
  description:
    "List all projects that pix has indexed on this machine. Use this to find the names and paths for the roots parameter of query when the answer may be outside the current repository.",
  success: Schema.Struct({ projects: Schema.Array(RegisteredProjectSchema) }),
  failure: Schema.String,
})
  .annotate(Tool.Title, "List Indexed Projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const StatusTool = Tool.make("status", {
  description:
    "Return metadata about the current pix index, including indexed files, chunks, size, and the embedding model. Use this to check whether the repository has an index before searching or refreshing it.",
  success: StatusResultSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Pix Index Status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const IndexTool = Tool.make("index", {
  description:
    "Refresh the current repository's pix index after source changes or before deliberate pre-warming. This is usually not required before query because query refreshes stale indexes automatically.",
  parameters: IndexRequestSchema,
  success: IndexResponseSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Refresh Pix Index")
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const AliasListTool = Tool.make("alias_list", {
  description:
    "List all saved pix query aliases. Use this to discover reusable named searches before constructing a new query.",
  success: Schema.Struct({ aliases: Schema.Array(QueryAliasSchema) }),
  failure: Schema.String,
})
  .annotate(Tool.Title, "List Saved Query Aliases")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const AliasAddTool = Tool.make("alias_add", {
  description:
    "Create or replace a saved pix query alias. Use aliases for recurring searches or, without a query, for a reusable set of roots and options; this changes the project's .pix/aliases.json file.",
  parameters: AliasAddRequestSchema,
  success: QueryAliasSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Save Query Alias")
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, false)

const AliasRemoveTool = Tool.make("alias_remove", {
  description:
    "Remove a saved pix query alias by name. Use only when the alias is no longer needed; this permanently changes the project's saved alias registry.",
  parameters: AliasNameRequestSchema,
  success: AliasRemoveResponseSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Remove Query Alias")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, false)

const AliasRunTool = Tool.make("alias_run", {
  description:
    "Run a saved pix query alias and optionally override its retrieval options for this call. An alias without a saved query needs one in this call. Use this for saved searches and scopes; use query for new semantic discovery.",
  parameters: AliasRunRequestSchema,
  success: QueryResponseSchema,
  failure: Schema.String,
})
  .annotate(Tool.Title, "Run Saved Query Alias")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const PixToolkit = Toolkit.make(
  QueryTool,
  ProjectListTool,
  StatusTool,
  IndexTool,
  AliasListTool,
  AliasAddTool,
  AliasRemoveTool,
  AliasRunTool,
)

/** Use cases and ports behind the tools. */
type Application =
  | ConfigStore
  | IndexProject
  | QueryProject
  | GetStatus
  | QueryAliasStore
  | ProjectRegistry
  | ProjectSearch

const QueryToolHandlersLive = PixToolkit.toLayer(
  Effect.gen(function* () {
    const application = yield* Effect.context<Application>()
    const server = yield* McpServer.McpServer
    const querySemaphore = yield* Semaphore.make(1)
    const runTool = <A, E extends { readonly message: string }>(
      effect: Effect.Effect<A, E, Application>,
    ) =>
      effect.pipe(
        Effect.provideContext(application),
        Effect.mapError((error) => errorText(formatError(error))),
      )
    /** For tools that change the index or need models. They run one at a time. */
    const runExclusive = <A, E extends { readonly message: string }>(
      effect: Effect.Effect<A, E, Application>,
    ) =>
      withProgress(
        server.notifications["notifications/progress"],
        querySemaphore.withPermits(1)(runTool(effect)),
      )
    return {
      query: (request: typeof QueryRequestSchema.Type) => runExclusive(runQuery(request)),
      project_list: () =>
        runTool(
          Effect.flatMap(ProjectRegistry, ({ list }) =>
            Effect.map(list, (projects) => ({ projects })),
          ),
        ),
      status: () => runTool(Effect.flatMap(GetStatus, (getStatus) => getStatus.getStatus)),
      index: (request: typeof IndexRequestSchema.Type) => runExclusive(runIndex(request)),
      alias_list: () => runTool(Effect.map(listAliases, (aliases) => ({ aliases }))),
      alias_add: (request: typeof AliasAddRequestSchema.Type) => runExclusive(addAlias(request)),
      alias_remove: (request: typeof AliasNameRequestSchema.Type) =>
        runExclusive(removeAlias(request)),
      alias_run: (request: typeof AliasRunRequestSchema.Type) => runExclusive(runAlias(request)),
    }
  }),
)

/** MCP tool registration backed by pix application use cases. */
export const PixMcpToolsLive = McpServer.toolkit(PixToolkit).pipe(
  Layer.provideMerge(QueryToolHandlersLive),
)

/**
 * Newest version first. Clients up to 2025-11-25 agree on a version in an `initialize` handshake,
 * newer ones send it with every request.
 */
const MCP_PROTOCOLS = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const

/** Hosts add this to the system prompt, so it covers what no single tool description can say. */
const INSTRUCTIONS =
  "Use query to find code or documents by meaning when you do not know the exact names, and text search for known identifiers. query refreshes the index itself, so call index only to prepare a large repository. Paths in results are relative to root. Tools work on the project the server was started in. query without roots also covers the default projects saved for it. To search others, pass names or paths from project_list as roots to query. If excludedRepositories in a response names the code you need, repeat the query with those roots. The first query of a project indexes it, which can take minutes. If the call times out, repeat it: finished work is kept."

/** Build the stdio MCP layer while leaving application services and `Stdio` injectable. */
export const pixMcpStdioLayer = (version: string) =>
  McpServer.layerStdio({
    name: "pix",
    version,
    instructions: INSTRUCTIONS,
    protocols: MCP_PROTOCOLS,
    registrations: PixMcpToolsLive,
    onStdinEnd: "interrupt",
  }).pipe(Layer.provide(Layer.succeed(Logger.LogToStderr)(true)))
