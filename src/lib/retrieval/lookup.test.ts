import { describe, expect, it } from "@effect/vitest"

import { buildBm25Index, rankBm25 } from "./bm25.js"
import { rankCamelCase } from "./camelcase.js"
import { buildQueryTermCoverage } from "./evidence-router.js"
import { buildIdentifierIndex } from "./identifier-index.js"
import { rankIdentity } from "./identity.js"

/** The database returns the indexes as parsed JSON. */
const stored = <T>(value: T): T => JSON.parse(JSON.stringify(value))

describe("words that every object has as a member", () => {
  const words = ["constructor", "toString", "valueOf", "__proto__", "constructor injection"]
  const indexesOf = (name: string) => ({
    bm25: stored(buildBm25Index([{ index: 0, text: name }])),
    identifiers: stored(buildIdentifierIndex([{ name, kind: "value", chunkIndex: 0 }])),
  })

  it.each(words)("%s finds nothing when the project does not contain it", (query) => {
    const { bm25, identifiers } = indexesOf("unrelated")
    expect(rankBm25(query, bm25)).toEqual([])
    expect(rankIdentity(query, identifiers)).toEqual([])
    expect(rankCamelCase(query, identifiers)).toEqual([])
    expect(buildQueryTermCoverage(query, bm25, identifiers)).toEqual({
      bm25Idf: 0,
      identity: 0,
      camelcase: 0,
    })
  })

  it.each(["constructor", "__proto__"])("%s is found when the project contains it", (name) => {
    const { bm25, identifiers } = indexesOf(name)
    expect(rankBm25(name, bm25)).toHaveLength(1)
    expect(rankIdentity(name, identifiers)).toHaveLength(1)
  })
})
