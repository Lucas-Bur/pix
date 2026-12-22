import { expect, test } from "@effect/vitest"

import { pathMatcher, withinDirectory } from "./path-filter.js"

const matches = (directory: string, patterns: readonly string[], path: string) =>
  pathMatcher(withinDirectory(directory, patterns))?.(path)

test("withinDirectory selects everything in the directory without patterns", () => {
  expect(matches("docs/a [old]", [], "docs/a [old]/deep/x.md")).toBe(true)
  expect(matches("docs", [], "src/docs/x.md")).toBe(false)
  expect(withinDirectory("", ["*.md"])).toEqual(["*.md"])
})

test("withinDirectory reads patterns relative to the directory", () => {
  expect(matches("docs", ["*.md"], "docs/x.md")).toBe(true)
  expect(matches("docs", ["*.md"], "docs/deep/x.md")).toBe(true)
  expect(matches("docs", ["*.md"], "src/x.md")).toBe(false)
  expect(matches("docs", ["/x.md"], "docs/x.md")).toBe(true)
  expect(matches("docs", ["/x.md"], "docs/deep/x.md")).toBe(false)
  expect(matches("docs", ["deep/*.md"], "docs/deep/x.md")).toBe(true)
  expect(matches("docs", ["deep/"], "docs/a/deep/x.md")).toBe(true)
  expect(matches("docs", ["*.md", "!x.md"], "docs/x.md")).toBe(false)
})
