import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import {
  ExistingSqliteIndexStoreLive,
  SqliteIndexStoreLive,
} from "../services/sqlite-index-store.js"

/** IndexStore, ConfigStore and ModelRegistry. Creates the index database when it is missing. */
export const IndexStoreLayer = SqliteIndexStoreLive.pipe(Layer.provide(NodeServices.layer))

/** The same for status and reset, which leave a directory without an index unchanged. */
export const ExistingIndexStoreLayer = ExistingSqliteIndexStoreLive.pipe(
  Layer.provide(NodeServices.layer),
)
