import { expect, test } from "@effect/vitest"

import { activePathWeights, DEFAULT_CONFIG, type Config } from "../../domain/config.js"
import { applyPathWeights, pathWeightsFor } from "./path-weights.js"

const lowerTests = activePathWeights({ testFiles: { lower: true, paths: [] }, pathWeights: [] })

const weightOf = (file: string, rules: Config["pathWeights"] = lowerTests) =>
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
  "App.Tests/Helpers.cs",
  "spec/models/user_spec.rb",
  "spec/support/login.rb",
  "src/test_parser.c",
  "src/parser_unittest.cc",
  "src/parser/test.rs",
  "shop/tests.py",
  "src/ParserSpec.scala",
  "pkg/testdata/input.json",
  "cypress/support/commands.ts",
  "web/login.cy.ts",
  "src/types.test-d.ts",
])("the patterns for test files lower the test path %s", (file) => {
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
  "spec/openapi.yaml",
  "docs/spec/index.md",
  "src/spec/parser.ts",
  "src/test_utils.ts",
  "src/contest.rs",
  "src/contests.py",
  "src/OpenApiSpec.ts",
])("the patterns for test files leave %s alone", (file) => {
  expect(weightOf(file)).toBe(1)
})

test("patterns of the project count as tests, and its path weights decide after them", () => {
  const pathWeights = [{ paths: ["test/resources/"], weight: 1 }]
  const testFiles = { lower: true, paths: ["*.servertest.ts"] }
  const rules = activePathWeights({ testFiles, pathWeights })
  expect(weightOf("web/a.servertest.ts")).toBe(1)
  expect(weightOf("web/a.servertest.ts", rules)).toBeLessThan(1)
  expect(weightOf("test/a.ts", rules)).toBeLessThan(1)
  expect(weightOf("test/resources/a.csv", rules)).toBe(1)
  expect(activePathWeights({ testFiles: { ...testFiles, lower: false }, pathWeights })).toEqual(
    pathWeights,
  )
})

test.each([
  ["how is a request parsed", false],
  ["latest contest", false],
  ["where is the parser tested", true],
  ["createTestServer", true],
  ["Welche Testfälle gibt es", true],
])("test files keep their rank for a query about tests: %s", (query, isAboutTests) => {
  const pathWeights = [{ paths: ["docs/"], weight: 0.5 }]
  const rules = pathWeightsFor(query, { ...DEFAULT_CONFIG, pathWeights })
  expect(weightOf("src/a.test.ts", rules) === 1).toBe(isAboutTests)
  expect(weightOf("docs/a.md", rules)).toBe(0.5)
})
