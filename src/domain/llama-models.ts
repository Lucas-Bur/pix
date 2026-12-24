import type { Config } from "./config.js"

/** Model of the reranker server that pix owns. */
export const RERANKER_MODEL = "bge-reranker-v2-m3"

/** Configuration used when opting into the optional reranker. */
export const DEFAULT_RERANKER = {
  url: "http://127.0.0.1:8091",
  candidates: 20,
} satisfies NonNullable<Config["reranker"]>

const codeQuery =
  "Instruct: Given a question, retrieve code that can help answer the question.\nQuery: "
const url = "http://127.0.0.1:8080"

/** Dense preset of new projects and the first choice in the settings menu. */
export const DEFAULT_LLAMA_EMBEDDING_MODEL = "f2llm-v2-80m"

/** Server settings of the default Dense preset. */
export const DEFAULT_LLAMA_SERVER: Config["embedder"]["llamaServer"] = {
  url,
  artifact: "F2LLM-v2-80M.Q8_0.gguf:last:v1",
  dimensions: 320,
  maxInputTokens: 1024,
  queryPrefix: codeQuery,
}

/** Settings for the exact GGUF artifacts evaluated in the staged retrieval benchmark. */
export const LLAMA_EMBEDDING_PRESETS = new Map<string, Config["embedder"]["llamaServer"]>([
  [DEFAULT_LLAMA_EMBEDDING_MODEL, DEFAULT_LLAMA_SERVER],
  [
    "bekko-a25m",
    {
      url,
      artifact: "bekko-embedding-v1-a25m-Q8_0.gguf:mean:v1",
      dimensions: 384,
      maxInputTokens: 2048,
    },
  ],
  [
    "qwen3-embedding-0.6b",
    {
      url,
      artifact: "Qwen3-Embedding-0.6B-Q8_0.gguf:last:v1",
      dimensions: 1024,
      maxInputTokens: 2048,
      queryPrefix: codeQuery,
    },
  ],
  [
    "jina-v2-code",
    {
      url,
      artifact: "jina-embeddings-v2-base-code-q8_0.gguf:mean:v1",
      dimensions: 768,
      maxInputTokens: 2048,
    },
  ],
])

/** Whether the selected Dense configuration requests a pix-owned server. */
export const managesDense = (model: string, server: Config["embedder"]["llamaServer"]) => {
  const preset = LLAMA_EMBEDDING_PRESETS.get(model)
  return server.managed ?? (preset?.artifact === server.artifact && preset.url === server.url)
}

/** Whether the optional reranker should launch a pix-owned rank-pooling server. */
export const managesReranker = (settings: NonNullable<Config["reranker"]>) =>
  settings.managed ?? settings.url === DEFAULT_RERANKER.url

/** Error text for a model that is not a preset. */
export const unknownPreset = (model: string) =>
  `Unknown GGUF preset "${model}". Available presets: ${[...LLAMA_EMBEDDING_PRESETS.keys()].join(", ")}`
