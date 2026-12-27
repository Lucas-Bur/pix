import { expect, test } from "@effect/vitest"

import type { ProjectQueryResponse } from "../../domain/query.js"
import { BASE_WEIGHTS } from "../../domain/retrieval.js"
import { mergeProjects } from "./merge-projects.js"

type Result = ProjectQueryResponse["results"][number]

const result = (file: string, score: number, dense: number, extra?: Partial<Result>): Result => ({
  rank: 1,
  score,
  channels: { dense },
  pathWeight: 1,
  file,
  startLine: 1,
  endLine: 2,
  text: null,
  contextBefore: null,
  contextAfter: null,
  ...extra,
})

const response = (root: string, results: readonly Result[]): ProjectQueryResponse => ({
  root,
  dense: { model: "f2llm-v2-80m", identity: "f2llm" },
  indexRefresh: { kind: "none", processedFiles: 0, reusedFiles: 0, cacheHits: 0, cacheMisses: 0 },
  results,
  validationErrors: [],
  warnings: [],
})

const locations = (responses: readonly ProjectQueryResponse[]) =>
  mergeProjects({ query: "test" }, responses).map(({ root, file, rank }) => [rank, root, file])

test("the best result of an unrelated project does not win by its fused score", () => {
  expect(
    locations([
      response("/unrelated", [result("a.md", 0.95, 0.2), result("b.md", 0.9, 0.1)]),
      response("/match", [result("c.md", 0.7, 0.8), result("d.md", 0.6, 0.7)]),
    ]),
  ).toEqual([
    [1, "/match", "c.md"],
    [2, "/match", "d.md"],
    [3, "/unrelated", "a.md"],
    [4, "/unrelated", "b.md"],
  ])
})

test("the weights that the projects chose for the query decide between their results", () => {
  const byDense = result("dense.md", 1, 0.9, { channels: { dense: 0.9, bm25: 1 } })
  const byWords = result("words.md", 1, 0.8, { channels: { dense: 0.8, bm25: 9 } })
  const first = (bm25: number) =>
    locations(
      [response("/a", [byDense]), response("/b", [byWords])].map((project) => ({
        ...project,
        weights: { ...BASE_WEIGHTS, bm25 },
      })),
    )[0]?.[2]
  expect(first(0.1)).toBe("dense.md")
  expect(first(5)).toBe("words.md")
})

test("reranker scores define the order when every project has them", () => {
  const first = response("/a", [
    result("a.md", 0.9, 0.9, { rerankScore: -2 }),
    result("tail.md", 0.8, 0.8),
  ])
  const second = response("/b", [result("b.md", 0.5, 0.5, { rerankScore: 3 })])
  expect(locations([first, second, response("/empty", [])]).map(([, , file]) => file)).toEqual([
    "b.md",
    "a.md",
    "tail.md",
  ])
  expect(locations([first, response("/c", [result("c.md", 0.5, 0.85)])])[1]).toEqual([
    2,
    "/c",
    "c.md",
  ])
})

test("a chunk found through a nested project appears once", () => {
  expect(
    locations([
      response("/work", [result("docs/a.md", 0.9, 0.9)]),
      response("/work/docs", [result("a.md", 0.9, 0.9), result("b.md", 0.5, 0.5)]),
    ]),
  ).toEqual([
    [1, "/work", "docs/a.md"],
    [2, "/work/docs", "b.md"],
  ])
  expect(mergeProjects({ query: "test" }, [response("/empty", [])])).toEqual([])
})

test("several chunks of one long line are all kept", () => {
  const responses = [
    response("/a", [result("data.txt", 0.9, 0.9), result("data.txt", 0.5, 0.5)]),
    response("/b", [result("b.md", 0.1, 0.1)]),
  ]
  expect(mergeProjects({ query: "test", groupByFile: false }, responses)).toHaveLength(3)
})

test("a file whose best chunk differs between nested projects appears once when grouped", () => {
  const responses = [
    response("/work", [result("docs/a.md", 0.9, 0.9)]),
    response("/work/docs", [result("a.md", 0.9, 0.8, { startLine: 40, endLine: 50 })]),
  ]
  expect(locations(responses)).toEqual([[1, "/work", "docs/a.md"]])
  expect(mergeProjects({ query: "test", groupByFile: false }, responses)).toHaveLength(2)
})

test("merging and path weights change the order, but no score", () => {
  const merge = (pathWeight: number) =>
    mergeProjects({ query: "test" }, [
      response("/a", [result("a.test.ts", 0.9, 0.9, { pathWeight })]),
      response("/b", [result("b.ts", 0.8, 0.8), result("c.ts", 0.1, 0.1)]),
    ])
  const ranked = (pathWeight: number) =>
    merge(pathWeight).map(({ rank, file, score }) => [rank, file, score])
  expect(ranked(1)).toEqual([
    [1, "a.test.ts", 0.9],
    [2, "b.ts", 0.8],
    [3, "c.ts", 0.1],
  ])
  expect(ranked(0.8)).toEqual([
    [1, "b.ts", 0.8],
    [2, "a.test.ts", 0.9],
    [3, "c.ts", 0.1],
  ])
  expect(merge(0.8)[1]).not.toHaveProperty("pathWeight")
})

test("signals for whole files count in the merged ranking", () => {
  const merge = (channels: Partial<Result["channels"]>) =>
    locations([
      response("/a", [result("a.ts", 0.9, 0.8), result("b.ts", 0.8, 0.79)]),
      response("/b", [
        result("c.ts", 0.9, 0.78, { channels: { dense: 0.78, ...channels } }),
        result("d.ts", 0.1, 0.1),
      ]),
    ])[0]
  expect(merge({})).toEqual([1, "/a", "a.ts"])
  expect(merge({ importNames: 4 })).toEqual([1, "/b", "c.ts"])
  expect(merge({ fileStart: 0.8 })).toEqual([1, "/b", "c.ts"])
})

test("coverage counts in the merged ranking", () => {
  const covered = (file: string, dense: number, coverage: number) =>
    result(file, 1, dense, { channels: { dense, coverage } })
  expect(
    locations([
      response("/a", [covered("some-words.md", 0.9, 0.1)]),
      response("/b", [covered("all-words.md", 0.89, 1), covered("none.md", 0.1, 0.1)]),
    ]).map(([, , file]) => file),
  ).toEqual(["all-words.md", "some-words.md", "none.md"])
})
