import { expect, it } from "@effect/vitest"

import { formatExcludedRepositories } from "./repositories.js"

it("names at most five repositories per directory", () => {
  expect(
    formatExcludedRepositories([
      { directory: "/work/repos", names: ["a", "b", "c", "d", "e", "f", "g"] },
      { directory: "/work", names: ["single"] },
    ]),
  ).toEqual([
    "Not included, because Git ignores them: a, b, c, d, e, and 2 more in /work/repos. Search them with --root",
    "Not included, because Git ignores them: single in /work. Search them with --root",
  ])
})
