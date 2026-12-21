import { DEFAULT_RERANKER, type Config } from "./config.js"

const codeQuery =
  "Instruct: Given a question, retrieve code that can help answer the question.\nQuery: "
const url = "http://127.0.0.1:8080"

/** Settings for the exact GGUF artifacts evaluated in the staged retrieval benchmark. */
export const LLAMA_EMBEDDING_PRESETS = new Map<
  string,
  NonNullable<Config["embedder"]["llamaServer"]>
>([
  [
    "f2llm-v2-80m",
    {
      url,
      artifact: "F2LLM-v2-80M.Q8_0.gguf:last:v1",
      dimensions: 320,
      maxInputTokens: 1024,
      queryPrefix: codeQuery,
    },
  ],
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

/** Compact default preset when switching to llama.cpp through settings. */
export const DEFAULT_LLAMA_EMBEDDING_MODEL = "f2llm-v2-80m"

/** Whether the selected Dense configuration requests a pix-owned server. */
export const managesDense = (
  model: string,
  server: NonNullable<Config["embedder"]["llamaServer"]>,
) => {
  const preset = LLAMA_EMBEDDING_PRESETS.get(model)
  return server.managed ?? (preset?.artifact === server.artifact && preset.url === server.url)
}

/** Whether the optional reranker should launch a pix-owned rank-pooling server. */
export const managesReranker = (settings: NonNullable<Config["reranker"]>) =>
  settings.managed ?? settings.url === DEFAULT_RERANKER.url
