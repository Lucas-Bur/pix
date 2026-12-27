import { expect, it } from "vitest"

import { buildBm25Index } from "./bm25.js"
import { rankCoverage } from "./coverage.js"

const rank = (query: string, chunks: readonly (readonly [file: string, text: string])[]) =>
  rankCoverage(
    query,
    buildBm25Index(chunks.map(([, text], index) => ({ index, text }))),
    chunks.map(([file], index) => ({ index, file })),
  )

const filler = Array.from({ length: 6 }, (_, index) => [`f${index}.ts`, "unrelated"] as const)

it("prefers a chunk with all words of the query to many hits of one word", () => {
  const ranked = rank("parse request header", [
    ["a.ts", "header header header header"],
    ["b.ts", "parse the request and its header"],
    ...filler,
  ])
  expect(ranked.map(({ chunkIndex }) => chunkIndex)).toEqual([1, 0])
  expect(ranked[0]?.score).toBeCloseTo(1)
})

it("counts words of the path, but only for a chunk that has a word itself", () => {
  const ranked = rank("cookie signature", [
    ["src/cookie.ts", "verify the signature"],
    ["src/other.ts", "verify the signature"],
    ["src/cookie.ts", "nothing"],
    ...filler,
  ])
  expect(ranked.map(({ chunkIndex }) => chunkIndex)).toEqual([0, 1])
})

it("ignores how a question is phrased, unless it has no other words", () => {
  const chunks = [["a.ts", "how is where the"], ["b.ts", "timeout"], ...filler] as const
  expect(rank("How is the timeout set?", chunks).map(({ chunkIndex }) => chunkIndex)).toEqual([1])
  expect(rank("where is", chunks).map(({ chunkIndex }) => chunkIndex)).toEqual([0])
})

it("finds nothing for unknown words, and names of Object.prototype are words", () => {
  expect(rank("missing", filler)).toEqual([])
  expect(rank("", filler)).toEqual([])
  expect(rank("constructor", [["a.ts", "constructor"], ...filler])).toHaveLength(1)
})

it("finds other forms of a word", () => {
  const forms = [
    ["a.ts", "retries"],
    ["b.ts", "retry"],
    ["c.ts", "retrying"],
    ["d.ts", "retried"],
  ] as const
  expect(rank("retry", [...forms, ...filler])).toHaveLength(4)
  expect(rank("stopped", [["a.ts", "stop stops stopping"], ...filler])).toHaveLength(1)
  // Not every s at the end is a plural.
  expect(rank("bus", [["a.ts", "bu"], ["b.ts", "class status"], ...filler])).toEqual([])
})
