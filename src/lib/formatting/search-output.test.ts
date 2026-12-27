import { expect, test } from "@effect/vitest"

import type { QueryResponse } from "../../domain/query.js"
import { applyCharBudget, formatBytes, formatResult, toQueryOutput } from "./search-output.js"

test("formatBytes returns 0 B for zero", () => {
  expect(formatBytes(0)).toBe("0 B")
})

test("formatBytes formats bytes to human-readable string", () => {
  expect(formatBytes(512)).toBe("512.0 B")
  expect(formatBytes(1024)).toBe("1.0 KB")
  expect(formatBytes(1536)).toBe("1.5 KB")
  expect(formatBytes(1048576)).toBe("1.0 MB")
})

test("formatBytes handles GB boundary", () => {
  expect(formatBytes(1073741824)).toBe("1.0 GB")
  expect(formatBytes(1610612736)).toBe("1.5 GB")
})

test("formatBytes caps at GB for values >= 1 TB", () => {
  expect(formatBytes(1099511627776)).toBe("1024.0 GB")
  expect(formatBytes(1e15)).toBe("931322.6 GB")
})

test("applyCharBudget returns all results when no maxChars", () => {
  const results = [
    {
      rank: 1,
      score: 0.98,
      file: "a.ts",
      startLine: 1,
      endLine: 1,
      text: "hello",
      contextBefore: null,
      contextAfter: null,
    },
    {
      rank: 2,
      score: 0.49,
      file: "b.ts",
      startLine: 1,
      endLine: 1,
      text: "world",
      contextBefore: null,
      contextAfter: null,
    },
  ]
  const applied = applyCharBudget(results)
  expect(applied.results).toHaveLength(2)
})

test("applyCharBudget truncates when budget is exceeded", () => {
  const results = [
    {
      rank: 1,
      score: 0.98,
      file: "a.ts",
      startLine: 1,
      endLine: 1,
      text: "hello world",
      contextBefore: null,
      contextAfter: null,
    },
    {
      rank: 2,
      score: 0.49,
      file: "b.ts",
      startLine: 1,
      endLine: 1,
      text: "foo bar baz",
      contextBefore: null,
      contextAfter: null,
    },
  ]
  const applied = applyCharBudget(results, 18)
  expect(applied.results.length).toBe(1)
  expect(applied.results[0].text).toContain(" [...]")
})

test("applyCharBudget preserves contextBefore and contextAfter when within budget", () => {
  const results: QueryResponse["results"] = [
    {
      rank: 1,
      score: 0.98,
      file: "a.ts",
      startLine: 1,
      endLine: 1,
      text: "hi",
      contextBefore: "ctx",
      contextAfter: "more",
    },
  ]
  const applied = applyCharBudget(results, 50)
  expect(applied.results).toHaveLength(1)
  expect(applied.results[0].text).toBe("hi")
})

test("applyCharBudget strips context when truncating", () => {
  const results: QueryResponse["results"] = [
    {
      rank: 1,
      score: 0.98,
      file: "a.ts",
      startLine: 1,
      endLine: 1,
      text: "hello world this is long text",
      contextBefore: "ctx",
      contextAfter: "more",
    },
  ]
  const applied = applyCharBudget(results, 25)
  expect(applied.results).toHaveLength(1)
  expect(applied.results[0].contextBefore).toBeNull()
  expect(applied.results[0].contextAfter).toBeNull()
})

test("applyCharBudget keeps text that fits when only the context is too long", () => {
  const result = {
    rank: 1,
    score: 0.98,
    file: "a.ts",
    startLine: 1,
    endLine: 1,
    text: "abc",
    contextBefore: "x".repeat(100),
    contextAfter: null,
  }
  expect(applyCharBudget([result], 60)).toEqual({
    results: [{ ...result, contextBefore: null }],
    truncated: true,
  })
})

test("applyCharBudget never cuts an emoji in half", () => {
  const result = {
    rank: 1,
    score: 0.98,
    file: "a.ts",
    startLine: 1,
    endLine: 1,
    text: "😀".repeat(50),
    contextBefore: null,
    contextAfter: null,
  }
  for (const limit of [40, 41]) {
    const text = applyCharBudget([result], limit).results[0]?.text
    expect(text).toMatch(/^(?:😀)+ \[\.\.\.\]$/u)
  }
})

const outputOf = (...results: QueryResponse["results"]) =>
  toQueryOutput({
    indexRefresh: {
      kind: "none",
      processedFiles: 0,
      reusedFiles: 0,
      cacheHits: 0,
      cacheMisses: 0,
    },
    results,
    validationErrors: [],
    warnings: [],
  }).results

test("a reranked result shows its reranker score next to the similarity", () => {
  const fused: QueryResponse["results"][number] = {
    rank: 1,
    score: 0.42,
    file: "a.ts",
    startLine: 1,
    endLine: 3,
    text: null,
    contextBefore: null,
    contextAfter: null,
  }
  const reranked = { ...fused, rerankScore: 2.5 }

  expect(formatResult(fused)).toBe("#1  a.ts:1-3 (similarity: 0.42)")
  expect(formatResult(reranked)).toBe("#1  a.ts:1-3 (rerank: 2.500, similarity: 0.42)")
  expect(outputOf(fused, reranked)).toEqual([
    { rank: 1, score: 0.42, file: "a.ts", startLine: 1, endLine: 3 },
    { rank: 1, score: 0.42, rerankScore: 2.5, file: "a.ts", startLine: 1, endLine: 3 },
  ])
})

test("grouped results list further matches of the file in text and JSON", () => {
  const result: QueryResponse["results"][number] = {
    rank: 1,
    score: 0.5,
    file: "config.yaml",
    startLine: 139,
    endLine: 167,
    otherRanges: [
      { startLine: 12, endLine: 30 },
      { startLine: 80, endLine: 95 },
    ],
    text: null,
    contextBefore: null,
    contextAfter: null,
  }
  expect(formatResult(result)).toBe("#1  config.yaml:139-167, also 12-30, 80-95 (similarity: 0.50)")
  expect(outputOf(result)[0]).toMatchObject({ otherRanges: result.otherRanges })
})

test("a part of a declaration names the declaration and its lines in text and JSON", () => {
  const result: QueryResponse["results"][number] = {
    rank: 1,
    score: 0.5,
    file: "a.ts",
    startLine: 30,
    endLine: 60,
    within: { name: "parse", startLine: 12, endLine: 90 },
    otherRanges: [{ startLine: 100, endLine: 120 }],
    text: null,
    contextBefore: null,
    contextAfter: null,
  }
  expect(formatResult(result)).toBe(
    "#1  a.ts:30-60 in parse (12-90), also 100-120 (similarity: 0.50)",
  )
  expect(outputOf(result)[0]).toMatchObject({ within: result.within })
})

test("shows the pages of a PDF instead of lines, and keeps the lines in JSON", () => {
  const result: QueryResponse["results"][number] = {
    rank: 1,
    score: 0.9,
    file: "docs/pump.pdf",
    page: 7,
    startLine: 210,
    endLine: 224,
    otherRanges: [
      { page: 12, startLine: 340, endLine: 351 },
      { page: 3, startLine: 80, endLine: 80 },
    ],
    text: null,
    contextBefore: null,
    contextAfter: null,
  }
  expect(formatResult(result)).toBe("#1  docs/pump.pdf page 7, also 12, 3 (similarity: 0.90)")
  const { results } = toQueryOutput({
    indexRefresh: { kind: "none", processedFiles: 0, reusedFiles: 1, cacheHits: 0, cacheMisses: 0 },
    results: [result],
    validationErrors: [],
    warnings: [],
  })
  expect(results[0]).toMatchObject({ page: 7, startLine: 210, endLine: 224 })
})
