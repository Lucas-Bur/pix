import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { ClipboardLive } from "../services/clipboard.js"
import { ProjectSearchLive } from "../services/project-search.js"
import { ProjectLayer } from "./project-layer.js"

/** Layer for `pix query --root`, which does not open the current project. */
export const ProjectSearchLayer = Layer.mergeAll(
  ProjectLayer,
  ProjectSearchLive,
  ClipboardLive.pipe(Layer.provide(NodeServices.layer)),
)
