import { expect, it } from "vitest"

import { chunkCacheKey, decodeChunks, encodeChunks } from "./chunk-cache.js"
import { chunkId } from "./chunk-id.js"

const text = "first line\nsecond line\n"
const chunkedFile = (file: string) => ({
  chunks: [
    { idx: 0, startLine: 1, endLine: 1, startOffset: 0, endOffset: 11 },
    { idx: 1, startLine: 2, endLine: 2, startOffset: 11, endOffset: 23 },
  ].map((chunk) => ({
    ...chunk,
    id: chunkId(file, `${chunk.startOffset}:${chunk.endOffset}`),
    file,
    text: text.slice(chunk.startOffset, chunk.endOffset),
  })),
  diagnostics: [
    { kind: "parser-fallback" as const, file, message: "No AST parser", parser: "go" as const },
  ],
})

it("restores chunks and diagnostics for a file with the same content at another path", () => {
  const encoded = encodeChunks(chunkedFile("docs/a.md"))!
  expect(new TextDecoder().decode(encoded)).not.toMatch(/docs|first/u)
  expect(decodeChunks(encoded, "other/b.md", text)).toEqual(chunkedFile("other/b.md"))
})

it("does not cache skipped chunks or accept unreadable entries", () => {
  const { chunks } = chunkedFile("a.md")
  const skipped = { kind: "skipped-chunk" as const, file: "a.md", message: "Cannot split a.md:1" }
  expect(encodeChunks({ chunks, diagnostics: [skipped] })).toBeNull()
  expect(decodeChunks(new TextEncoder().encode("{}"), "a.md", text)).toBeNull()
})

it("separates entries by extension, contract, and content", () => {
  const keys = [
    chunkCacheKey("contract", "a.ts", "hash"),
    chunkCacheKey("contract", "a.py", "hash"),
    chunkCacheKey("other", "a.ts", "hash"),
    chunkCacheKey("contract", "a.ts", "other"),
    chunkCacheKey("contract", "a.ts", "hash", true),
  ]
  expect(new Set(keys).size).toBe(5)
  expect(chunkCacheKey("contract", "dir/b.ts", "hash")).toBe(keys[0])
})
