import { expect, test } from "@effect/vitest"

import { groupByFile } from "./group-by-file.js"

const chunk = (file: string, startLine: number, endLine = startLine) => ({
  file,
  startLine,
  endLine,
})

test("lists the next matches of a file and each line range once", () => {
  expect(
    groupByFile(
      [chunk("a.json", 1), chunk("a.json", 1), chunk("b.md", 3, 9), chunk("a.json", 2)].concat(
        chunk("a.json", 2),
      ),
      2,
    ),
  ).toEqual([
    { file: "a.json", startLine: 1, endLine: 1, otherRanges: [{ startLine: 2, endLine: 2 }] },
    { file: "b.md", startLine: 3, endLine: 9 },
  ])
})

test("stops at the first file beyond the limit", () => {
  expect(groupByFile([chunk("a.md", 1), chunk("b.md", 1), chunk("a.md", 5)], 1)).toEqual([
    chunk("a.md", 1),
  ])
})

test("lists each page of a PDF once", () => {
  const onPage = (page: number, startLine: number) => ({ ...chunk("a.pdf", startLine), page })
  expect(groupByFile([onPage(2, 9), onPage(2, 14), onPage(5, 30), onPage(5, 33)], 1)).toEqual([
    { ...onPage(2, 9), otherRanges: [{ page: 5, startLine: 30, endLine: 30 }] },
  ])
})
