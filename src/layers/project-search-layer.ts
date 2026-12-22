import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { ClipboardLive } from "../services/clipboard.js"
import { ProjectSearchLive } from "../services/project-search.js"
import { AliasLayer } from "./alias-layer.js"
import { ConfigLayer } from "./config-layer.js"
import { ProjectLayer } from "./project-layer.js"

/** Layer for `pix query`: options, and a search that does not open the current project. */
export const ProjectSearchLayer = Layer.mergeAll(
  AliasLayer,
  ConfigLayer,
  ProjectLayer,
  ProjectSearchLive,
  ClipboardLive.pipe(Layer.provide(NodeServices.layer)),
)
