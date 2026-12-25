import { Layer } from "effect"

import { FindSimilarLive } from "../application/find-similar.js"
import { IndexProjectLive } from "../application/index-project.js"
import { QueryProjectLive } from "../application/query-project.js"
import { commandLayer } from "./command-layer.js"
import { FullInfraLayer } from "./full-infra-layer.js"

/** Layer for `pix query` and `pix similar`, which both refresh the index first. */
export const QueryLayer = commandLayer(
  Layer.merge(QueryProjectLive, FindSimilarLive.pipe(Layer.provideMerge(IndexProjectLive))),
  FullInfraLayer,
)
