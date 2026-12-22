import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { QueryAliasStoreLive } from "../services/query-alias-store.js"
import { ProjectLayer } from "./project-layer.js"

/** Layer for the saved aliases and the projects they name. It does not open the index. */
export const AliasLayer = Layer.merge(
  QueryAliasStoreLive.pipe(Layer.provide(NodeServices.layer)),
  ProjectLayer,
)
