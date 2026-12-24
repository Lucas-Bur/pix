import { Cause, Clock, Effect, Exit, Layer, Logger, Schema, Semaphore } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import * as McpProtocol from "effect/ai/McpProtocol"

import type { IndexProject } from "../application/index-project.js"
import type { QueryProject } from "../application/query-project.js"
import { runQuery } from "../application/run-query.js"
import {
  ParserStore,
  ProjectRegistry,
  QueryAliasStore,
  QueryLog,
  type ProjectSearch,
} from "../domain/ports.js"
import { RegisteredProjectSchema } from "../domain/project.js"
import type { QueryAlias } from "../domain/query-alias.js"
import { QueryOutputSchema, QueryRequestSchema, type QueryResponse } from "../domain/query.js"
import { errorText, formatError } from "../lib/errors/error-format.js"
import { NO_PARSERS } from "../lib/formatting/diagnostics.js"
import { toQueryOutput } from "../lib/formatting/search-output.js"
import { makeRestartable } from "../lib/restartable.js"
import { withProgress } from "./progress.js"

const { query, roots, top, ignorePath, onlyPath } = QueryRequestSchema.fields

/**
 * Source text of one response. Claude Code moves large tool results into a file, where the agent
 * has to read them again. A saved alias can set another limit.
 */
const MAX_CHARACTERS = 20_000

/** Effect sends the message of an `Error` as plain text, but any other failure as JSON. */
class QueryToolError extends Schema.TaggedError<QueryToolError>()("QueryToolError", {
  message: Schema.String,
}) {}

const queryParameters = Schema.Struct({
  query: Schema.optional(query),
  alias: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({
        description:
          "Saved alias whose roots, options and search text apply unless this call sets them. Only an alias with a saved search text replaces query.",
      }),
    ),
  ),
  roots,
  top,
  ignorePath,
  onlyPath,
  includeText: Schema.optional(
    Schema.Boolean.pipe(
      Schema.annotate({
        description: `Return the source text of each result as well (default: false). Five results take about 2,000 tokens with text and 200 without. Results beyond ${MAX_CHARACTERS} characters are left out by default.`,
      }),
    ),
  ),
})

const QueryTool = Tool.make("query", {
  description:
    "Find files related to a concept, in the current repository and its default projects, or in the projects named in roots. Use this first when exploring an unfamiliar codebase, then read the returned files at startLine-endLine and otherRanges. The index in .pix is refreshed first, source files are never changed. Do not use this for exact identifier or literal-string lookup when the name is already known.",
  parameters: queryParameters.annotate({
    messageUnexpectedKey: `Unknown argument. Accepted arguments: ${Object.keys(queryParameters.fields).join(", ")}.`,
  }),
  success: QueryOutputSchema,
  failure: QueryToolError,
})
  .annotate(Tool.Title, "Semantic Repository Discovery")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

const ProjectListTool = Tool.make("project_list", {
  description:
    "List all projects that pix has indexed on this machine. Use this to find the names and paths for the roots parameter of query when the answer may be outside the current repository.",
  success: Schema.Struct({ projects: Schema.Array(RegisteredProjectSchema) }),
})
  .annotate(Tool.Title, "List Indexed Projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)

/** What a query found, without source text. The channel scores tell why a result was ranked. */
const describeResponse = ({ root, indexRefresh, warnings, results }: QueryResponse) => ({
  root,
  indexRefresh,
  warnings,
  results: results.map(
    ({ text: _text, contextBefore: _before, contextAfter: _after, ...result }) => result,
  ),
})

const PixToolkit = Toolkit.make(QueryTool, ProjectListTool)

const queryToolHandlers = <E>(
  searchLayer: Layer.Layer<IndexProject | QueryProject | ProjectSearch, E>,
) =>
  PixToolkit.toLayer(
    Effect.gen(function* () {
      const projects = yield* Effect.context<QueryAliasStore | ProjectRegistry>()
      const search = yield* makeRestartable(Layer.build(searchLayer))
      const server = yield* McpServer.McpServer
      const { list } = yield* ProjectRegistry
      const queryLog = yield* QueryLog
      /** Record a query with its result, also when it failed or the host gave up waiting. */
      const logged = <E2, R>(
        input: Tool.Parameters<typeof QueryTool>,
        run: Effect.Effect<QueryResponse, E2, R>,
      ) =>
        Effect.flatMap(Clock.currentTimeMillis, (start) =>
          Effect.onExit(run, (exit) =>
            Effect.flatMap(Clock.currentTimeMillis, (end) =>
              queryLog.append({
                project: process.cwd(),
                request: input,
                durationMs: end - start,
                ...(Exit.isSuccess(exit)
                  ? describeResponse(exit.value)
                  : {
                      error: Cause.hasInterruptsOnly(exit.cause)
                        ? "interrupted"
                        : errorText(formatError(Cause.squash(exit.cause))),
                    }),
              }),
            ),
          ),
        )
      // Searches change the index and need models, so they run one at a time.
      const querySemaphore = yield* Semaphore.make(1)
      return {
        query: ({ includeText, ...input }: Tool.Parameters<typeof QueryTool>) =>
          runQuery(
            { ...input, noContent: includeText === undefined ? undefined : !includeText },
            { noContent: true, maxCharacters: MAX_CHARACTERS },
          ).pipe(
            (run) => Effect.flatMap(search.get, (context) => Effect.provideContext(run, context)),
            Effect.provideContext(projects),
            (run) => logged({ includeText, ...input }, run),
            Effect.map(toQueryOutput),
            Effect.mapError(
              (error) => new QueryToolError({ message: errorText(formatError(error)) }),
            ),
            querySemaphore.withPermits(1),
            (call) => withProgress(server.notifications["notifications/progress"], call),
          ),
        project_list: () => Effect.map(list, (projects) => ({ projects })),
      }
    }),
  )

/**
 * MCP tool registration backed by pix application use cases. The first query builds the search
 * layer, so the host sees why that failed, for example an invalid config, as the result of the
 * query. The next query tries again.
 */
export const pixMcpTools = <E>(
  searchLayer: Layer.Layer<IndexProject | QueryProject | ProjectSearch, E>,
) => McpServer.toolkit(PixToolkit).pipe(Layer.provideMerge(queryToolHandlers(searchLayer)))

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

/**
 * Hosts add this to the system prompt, so it covers what no single tool description can say.
 * Everything besides searching belongs to the CLI, because each further tool costs tokens in every
 * session.
 */
const INSTRUCTIONS =
  "Use query to find code or documents by meaning when you do not know the exact names, and text search for known identifiers. Write the question, keywords and a guessed name into one query. query refreshes the index itself. Results name files and lines relative to root, so read those lines or pass includeText. Without roots, query searches the project the server was started in and the default projects saved for it. To search others, pass names or paths from project_list as roots. If excludedRepositories in a response names the code you need, repeat the query with those roots. The first query of a project indexes it, which can take minutes. If the call times out, repeat it: finished work is kept. To save aliases or default projects, change settings, or see the index status, run pix --help in a shell."

/** The saved aliases do not need a tool, because an agent has to know them before it searches. */
const describeAliases = (aliases: readonly QueryAlias[]) =>
  aliases.length === 0
    ? ""
    : ` Saved values for alias: ${aliases
        .map(({ name, query, options }) => `${name} ${JSON.stringify({ query, ...options })}`)
        .join(", ")}`

/** Build the stdio MCP layer while leaving application services and `Stdio` injectable. */
export const pixMcpStdioLayer = <E>(
  version: string,
  searchLayer: Layer.Layer<IndexProject | QueryProject | ProjectSearch, E>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* QueryAliasStore
      // An unreadable file is reported by the first query.
      const aliases = yield* Effect.orElseSucceed(store.list, () => [])
      const { size: parsers } = yield* (yield* ParserStore).installed
      return McpServer.layerStdio({
        name: "pix",
        version,
        instructions: `${INSTRUCTIONS}${parsers === 0 ? ` ${NO_PARSERS}` : ""}${describeAliases(aliases)}`,
        protocols: MCP_PROTOCOLS,
        registrations: pixMcpTools(searchLayer),
        onStdinEnd: "interrupt",
      })
    }),
  ).pipe(Layer.provide(Layer.succeed(Logger.LogToStderr)(true)))
