import { NodeServices, NodeStdio } from "@effect/platform-node"
import { Layer } from "effect"

import { IndexProjectLive } from "../application/index-project.js"
import { QueryProjectLive } from "../application/query-project.js"
import { McpDisplayLive } from "../mcp/display.js"
import { pixMcpStdioLayer } from "../mcp/server.js"
import { ProjectRegistryLive } from "../services/project-registry.js"
import { QueryAliasStoreLive } from "../services/query-alias-store.js"
import { VERSION } from "../version.js"
import { commandLayer } from "./command-layer.js"
import { FullInfraLayer } from "./full-infra-layer.js"

const SearchLive = commandLayer(
  Layer.merge(IndexProjectLive, QueryProjectLive),
  FullInfraLayer,
).pipe(Layer.provide(McpDisplayLive))

/** Complete long-running stdio MCP server layer. */
const McpLayer = pixMcpStdioLayer(VERSION, SearchLive).pipe(
  Layer.provide(Layer.merge(QueryAliasStoreLive, ProjectRegistryLive)),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeStdio.layer),
)

export default McpLayer
