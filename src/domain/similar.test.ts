import { expect, it } from "@effect/vitest"

import { overlaps, parsePlace } from "./similar.js"

it.each([
  ["src/a.ts", { path: "src/a.ts" }],
  ["src/a.ts:12", { path: "src/a.ts", startLine: 12 }],
  ["src/a.ts:12-40", { path: "src/a.ts", startLine: 12, endLine: 40 }],
  ["C:\\code\\a.ts:3", { path: "C:\\code\\a.ts", startLine: 3 }],
  ["odd:name.ts", { path: "odd:name.ts" }],
  ["src/a.ts:0", null],
  ["src/a.ts:9-3", null],
  ["", null],
])("reads the place %s", (text, place) => {
  expect(parsePlace(text)).toEqual(place)
})

it("ranges overlap when they share a line", () => {
  const range = { startLine: 5, endLine: 9 }
  expect(overlaps(range, { startLine: 9, endLine: 12 })).toBe(true)
  expect(overlaps(range, { startLine: 1, endLine: 4 })).toBe(false)
})
