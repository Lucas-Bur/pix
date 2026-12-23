import { readFileSync } from "node:fs"

import { expect, test } from "@effect/vitest"
import { Schema } from "effect"

import { ConfigSchema, type Config } from "../../domain/config.js"
import { applyPathWeights } from "./path-weights.js"

/** The entry for test files that the guide recommends. */
const documented = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ pathWeights: ConfigSchema.fields.pathWeights })),
)(/```json\n(\{\s+"pathWeights"[^`]+)```/u.exec(readFileSync("docs/guide.md", "utf8"))?.[1])

const weightOf = (file: string, rules: Config["pathWeights"] = documented.pathWeights) =>
  applyPathWeights([{ file, score: 1 }], rules)[0]!.pathWeight

test("a lower weight moves a result down but keeps it", () => {
  const results = [
    { file: "src/a.test.ts", score: 0.8 },
    { file: "src/a.ts", score: 0.6 },
    { file: "src/b.ts", score: 0.3 },
  ]
  expect(applyPathWeights(results, [{ paths: ["*.test.ts"], weight: 0.5 }])).toEqual([
    { file: "src/a.ts", score: 0.6, pathWeight: 1 },
    { file: "src/a.test.ts", score: 0.4, pathWeight: 0.5 },
    { file: "src/b.ts", score: 0.3, pathWeight: 1 },
  ])
  expect(applyPathWeights(results, []).map(({ score }) => score)).toEqual([0.8, 0.6, 0.3])
})

test("the last matching rule decides", () => {
  const rules = [
    { paths: ["test/"], weight: 0.5 },
    { paths: ["test/resources/"], weight: 1 },
  ]
  expect(weightOf("test/a.ts", rules)).toBe(0.5)
  expect(weightOf("test/resources/a.csv", rules)).toBe(1)
  expect(weightOf("test/resources/a.csv", rules.toReversed())).toBe(0.5)
})

test.each([
  "src/test/java/com/acme/User.java",
  "service/src/test/resources/users.csv",
  "app/src/androidTest/kotlin/Login.kt",
  "tests/cli.rs",
  "src/parser/tests.rs",
  "packages/ui/__tests__/button.js",
  "src/query.test.ts",
  "src/query.spec.tsx",
  "src/query.spec.mts",
  "pkg/test_routing.py",
  "pkg/routing_test.py",
  "conftest.py",
  "src/UserServiceTest.kt",
  "src/UserServiceTests.java",
  "src/UserServiceIT.java",
])("the documented patterns lower the test path %s", (file) => {
  expect(weightOf(file)).toBeLessThan(1)
})

test.each([
  "src/latest.ts",
  "src/contest.py",
  "src/attest.rs",
  "src/audit.ts",
  "src/unit.py",
  "docs/AUDIT.md",
  "LICENSE-MIT.txt",
  "src/testing.ts",
  "src/TestController.java",
  "src/contests/list.py",
  "src/latest/index.ts",
  "api/openapi.spec.yaml",
])("the documented patterns leave %s alone", (file) => {
  expect(weightOf(file)).toBe(1)
})
