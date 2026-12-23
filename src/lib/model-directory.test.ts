import { expect, it } from "vitest"

import { embeddingCacheFile, modelDirectory, queryLogDirectory } from "./model-directory.js"

it("stores models in the user cache of each platform", () => {
  const windows = { platform: "win32", home: "C:\\Users\\Example" } as const
  expect(modelDirectory({ ...windows, env: {} })).toBe(
    "C:\\Users\\Example\\AppData\\Local\\pix\\models",
  )
  expect(modelDirectory({ ...windows, env: { LOCALAPPDATA: "D:\\Local" } })).toBe(
    "D:\\Local\\pix\\models",
  )
  const linux = { platform: "linux", home: "/home/example" } as const
  expect(modelDirectory({ ...linux, env: {} })).toBe("/home/example/.cache/pix/models")
  expect(modelDirectory({ ...linux, env: { XDG_CACHE_HOME: "/cache" } })).toBe("/cache/pix/models")
  expect(modelDirectory({ platform: "darwin", home: "/Users/example", env: {} })).toBe(
    "/Users/example/.cache/pix/models",
  )
})

it("prefers PIX_MODEL_DIR", () => {
  expect(modelDirectory({ env: { PIX_MODEL_DIR: "/models" } })).toBe("/models")
})

it("stores embeddings next to the models unless PIX_EMBEDDING_CACHE says otherwise", () => {
  const linux = { platform: "linux", home: "/home/example" } as const
  expect(embeddingCacheFile({ ...linux, env: {} })).toBe("/home/example/.cache/pix/embeddings-1.db")
  expect(embeddingCacheFile({ env: { PIX_EMBEDDING_CACHE: "/data/pix.db" } })).toBe("/data/pix.db")
  expect(embeddingCacheFile({ env: { PIX_EMBEDDING_CACHE: "off" } })).toBeNull()
})

it("logs queries next to the models unless PIX_QUERY_LOG says otherwise", () => {
  const linux = { platform: "linux", home: "/home/example" } as const
  expect(queryLogDirectory({ ...linux, env: {} })).toBe("/home/example/.cache/pix/queries")
  expect(queryLogDirectory({ env: { PIX_QUERY_LOG: "/logs" } })).toBe("/logs")
  expect(queryLogDirectory({ env: { PIX_QUERY_LOG: "off" } })).toBeNull()
})
