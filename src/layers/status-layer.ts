import { Layer } from "effect"

import { GetStatusLive } from "../application/get-status.js"
import { commandLayer } from "./command-layer.js"
import { ExistingIndexStoreLayer } from "./index-store-layer.js"
import { ParserLayer } from "./parser-layer.js"

/** Layer for `pix status`: `GetStatus` use case + `IndexStore` and `ParserStore` infra. */
export const StatusLayer = commandLayer(
  GetStatusLive,
  Layer.merge(ExistingIndexStoreLayer, ParserLayer),
)
