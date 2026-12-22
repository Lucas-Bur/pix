import { describe, expect, it } from "@effect/vitest"

import { tokenize } from "./tokenize.js"

describe("tokenize", () => {
  it("splits on whitespace", () => {
    expect(tokenize("hello world")).toEqual(["hello", "world"])
  })

  it("splits on punctuation", () => {
    expect(tokenize("hello, world!")).toEqual(["hello", "world"])
  })

  it("splits underscores", () => {
    expect(tokenize("hello_world")).toEqual(["hello", "world"])
  })

  it("lowercases all tokens", () => {
    expect(tokenize("Hello WORLD")).toEqual(["hello", "world"])
  })

  it("filters empty tokens", () => {
    expect(tokenize("  hello   world  ")).toEqual(["hello", "world"])
  })

  it("returns empty array for empty string", () => {
    expect(tokenize("")).toEqual([])
  })

  it("splits camelCase", () => {
    expect(tokenize("camelCase")).toEqual(["camel", "case"])
  })

  it("splits PascalCase", () => {
    expect(tokenize("PascalCase")).toEqual(["pascal", "case"])
  })

  it("splits snake_case", () => {
    expect(tokenize("snake_case")).toEqual(["snake", "case"])
  })

  it("keeps letters outside of a-z inside of a word", () => {
    expect(tokenize("Rückläufer prüfen, größePrüfen")).toEqual([
      "rückläufer",
      "prüfen",
      "größe",
      "prüfen",
    ])
  })

  it("treats composed and decomposed umlauts as the same word", () => {
    expect(tokenize("pru\u0308fen")).toEqual(tokenize("pr\u00fcfen"))
  })
})
