import { expect, it } from "@effect/vitest"

import { benchmarkIndexPath } from "../retrieval/execution/benchmark-cache.js"

const chunks = [
  { id: "a", text: "one" },
  { id: "b", text: "two" },
]

it("reuses stored vectors only for the same chunks and model settings", () => {
  const path = benchmarkIndexPath(chunks, "model")

  expect(benchmarkIndexPath([...chunks], "model")).toBe(path)
  expect(benchmarkIndexPath(chunks, "other model")).not.toBe(path)
  expect(benchmarkIndexPath(chunks.slice(0, 1), "model")).not.toBe(path)
  expect(benchmarkIndexPath([chunks[0]!, { id: "b", text: "2" }], "model")).not.toBe(path)
})
