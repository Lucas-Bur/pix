import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { IndexProjectLive } from "../application/index-project.js"
import { QueryProjectLive } from "../application/query-project.js"
import { launchForClient } from "../mcp/client-connection.js"
import { McpDisplayLive } from "../mcp/display.js"
import { pixMcpStdioLayer } from "../mcp/server.js"
import { ConfigStoreLive } from "../services/config-store.js"
import { ParserStoreLive } from "../services/parser-store.js"
import { ProjectRegistryLive } from "../services/project-registry.js"
import { QueryAliasStoreLive } from "../services/query-alias-store.js"
import { QueryLogLive } from "../services/query-log.js"
import { VERSION } from "../version.js"
import { commandLayer } from "./command-layer.js"
import { FullInfraLayer } from "./full-infra-layer.js"

const SearchLive = commandLayer(
  Layer.merge(IndexProjectLive, QueryProjectLive),
  FullInfraLayer,
).pipe(Layer.provide(McpDisplayLive))

/** Complete long-running MCP server layer. The command provides `Stdio`. */
export const McpLayer = pixMcpStdioLayer(VERSION, SearchLive).pipe(
  Layer.provide(
    Layer.mergeAll(
      ConfigStoreLive,
      ParserStoreLive,
      QueryAliasStoreLive,
      ProjectRegistryLive,
      QueryLogLive,
    ).pipe(Layer.provide(NodeServices.layer)),
  ),
)

/** The MCP server as a program that ends with its client. */
export default launchForClient(McpLayer)
