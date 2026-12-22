import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { QueryAliasStoreLive } from "../services/query-alias-store.js"

/** Layer for the saved aliases. It does not open the index of the project. */
export const AliasLayer = QueryAliasStoreLive.pipe(Layer.provide(NodeServices.layer))
