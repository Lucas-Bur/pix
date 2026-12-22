import { describe, expect, it } from "@effect/vitest"

import { buildIdentifierIndex } from "./identifier-index.js"
import { rankIdentity } from "./identity.js"

describe("rankIdentity", () => {
  it("returns the chunk where the exact identifier name is defined", () => {
    const index = { exact: { dtypemismatcherror: [3] }, split: {} }
    const result = rankIdentity("DtypeMismatchError", index)
    expect(result).toEqual([{ chunkIndex: 3, score: 1.0 }])
  })

  it("returns multiple chunks if the identifier appears in several of them", () => {
    const index = { exact: { somefunction: [3, 7, 12] }, split: {} }
    const result = rankIdentity("someFunction", index)
    expect(result).toEqual([
      { chunkIndex: 3, score: 1.0 },
      { chunkIndex: 7, score: 1.0 },
      { chunkIndex: 12, score: 1.0 },
    ])
  })

  it("returns empty array when the query does not match any identifier", () => {
    const index = { exact: { foo: [0] }, split: {} }
    expect(rankIdentity("bar", index)).toEqual([])
  })

  it("returns empty array for an empty query", () => {
    const index = { exact: { foo: [0] }, split: {} }
    expect(rankIdentity("", index)).toEqual([])
  })

  it("is case-insensitive (query and keys are lowercased before lookup)", () => {
    const index = { exact: { resolveembedderconfig: [3] }, split: {} }
    expect(rankIdentity("resolveEmbedderConfig", index)).toEqual([{ chunkIndex: 3, score: 1.0 }])
    expect(rankIdentity("RESOLVEEMBEDDERCONFIG", index)).toEqual([{ chunkIndex: 3, score: 1.0 }])
  })

  it("finds an identifier with an umlaut in composed and decomposed form", () => {
    const index = buildIdentifierIndex([{ name: "pru\u0308fen", kind: "function", chunkIndex: 1 }])
    expect(rankIdentity("pr\u00fcfen", index)).toEqual([{ chunkIndex: 1, score: 1 }])
    expect(rankIdentity("pru\u0308fen", index)).toEqual([{ chunkIndex: 1, score: 1 }])
  })

  it("finds identifiers that a question mentions", () => {
    const index = buildIdentifierIndex([
      { name: "runQuery", kind: "function", chunkIndex: 3 },
      { name: "max_size", kind: "value", chunkIndex: 5 },
      { name: "run", kind: "function", chunkIndex: 7 },
    ])
    expect(rankIdentity("Where is runQuery called?", index)).toEqual([{ chunkIndex: 3, score: 1 }])
    expect(rankIdentity("who reads max_size", index)).toEqual([{ chunkIndex: 5, score: 1 }])
    expect(rankIdentity("what does `run` do", index)).toEqual([{ chunkIndex: 7, score: 1 }])
  })

  it("recognizes names with acronyms and digits, and names in quoted code", () => {
    const names = ["HTTPException", "base64Encode", "Scanner", "tokenize"]
    const index = buildIdentifierIndex(
      names.map((name, chunkIndex) => ({ name, kind: "function", chunkIndex })),
    )
    const found = (query: string) => rankIdentity(query, index).map(({ chunkIndex }) => chunkIndex)
    expect(found("who throws HTTPException")).toEqual([0])
    expect(found("where is base64Encode used")).toEqual([1])
    expect(found("how does `foo.Scanner` find files")).toEqual([2])
    expect(found("what does `tokenize()` return")).toEqual([3])
    expect(found("does the Scanner` tokenize files")).toEqual([])
  })

  it("does not take plain words and product names of a question for identifiers", () => {
    const index = buildIdentifierIndex([
      { name: "run", kind: "function", chunkIndex: 1 },
      { name: "constructor", kind: "function", chunkIndex: 2 },
      { name: "websocket", kind: "value", chunkIndex: 3 },
    ])
    expect(rankIdentity("Where do we run the WebSocket constructor", index)).toEqual([])
  })

  it("ranks chunks that declare several mentioned identifiers first", () => {
    const index = buildIdentifierIndex([
      { name: "loadUser", kind: "function", chunkIndex: 1 },
      { name: "loadUser", kind: "function", chunkIndex: 2 },
      { name: "saveUser", kind: "function", chunkIndex: 2 },
    ])
    expect(rankIdentity("loadUser and saveUser", index)).toEqual([
      { chunkIndex: 2, score: 2 },
      { chunkIndex: 1, score: 1 },
    ])
  })

  it("ignores a mentioned name that is declared all over the project", () => {
    const index = buildIdentifierIndex([
      ...Array.from({ length: 21 }, (_, chunkIndex) => ({
        name: "__init__",
        kind: "function" as const,
        chunkIndex,
      })),
      { name: "loadUser", kind: "function", chunkIndex: 30 },
    ])
    expect(rankIdentity("what does __init__ of loadUser do", index)).toEqual([
      { chunkIndex: 30, score: 1 },
    ])
  })
})
