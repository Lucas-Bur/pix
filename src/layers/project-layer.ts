import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { ProjectRegistryLive } from "../services/project-registry.js"

/** Layer for `pix project` and for the global `--project` setting. */
export const ProjectLayer = ProjectRegistryLive.pipe(Layer.provide(NodeServices.layer))
