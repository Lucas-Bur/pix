import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { ClipboardLive } from "../services/clipboard.js"
import { ProjectSearchLive } from "../services/project-search.js"
import { QueryLogLive } from "../services/query-log.js"
import { AliasLayer } from "./alias-layer.js"

/**
 * Layer for `pix query`: options, the query log, and a search that does not open the current
 * project.
 */
export const ProjectSearchLayer = Layer.mergeAll(
  AliasLayer,
  ProjectSearchLive,
  Layer.merge(ClipboardLive, QueryLogLive).pipe(Layer.provide(NodeServices.layer)),
)
