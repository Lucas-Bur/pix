import { expect, it } from "vitest"

import { modelDirectory } from "./model-directory.js"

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
