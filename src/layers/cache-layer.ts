import { ClearEmbeddingCacheLive } from "../application/clear-embedding-cache.js"
import { EmbeddingCacheLive } from "../services/embedding-cache.js"
import { commandLayer } from "./command-layer.js"

/** Layer for embedding-cache maintenance commands. */
export const CacheLayer = commandLayer(ClearEmbeddingCacheLive, EmbeddingCacheLive)
