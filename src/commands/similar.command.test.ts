import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { vi } from "vitest"

import {
  assertCommandError,
  expectJsonEntry,
  expectLogEntry,
  runCommand,
} from "../../tests/test-utils/command.js"
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { makePdf } from "../../tests/test-utils/pdf.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { FindSimilar, FindSimilarLive } from "../application/find-similar.js"
import { Embedder } from "../domain/ports.js"
import { StartDirectory } from "../domain/start-directory.js"
import { ScannerLive } from "../services/scanner.js"
import { similarCommand } from "./similar.js"

const run = runCommand(similarCommand)

const load = (name: string, value: string) => `export function ${name}(${value}: string) {
  for (const part of ${value}.split(",")) {
    if (part.length > 10) return null
    save(part, { name: "${name}" })
  }
  return ${value}
}`

const FILES = {
  "src/load.ts": `import { save } from "./save.js"\n\n${load("loadUser", "input")}\n`,
  "src/other.ts": `const size = 1\n${load("loadTeam", "text")}\n`,
  "src/size.ts": "export const size = 1\n",
  "test/load.test.ts": `${load("loadTest", "value")}\n`,
  "docs/load.md": "# Load users\n\nUsers are loaded.\n",
}

/** Embedder whose vector tells whether a text is about users. */
const embedding = (text: string) => {
  const vector = new Float32Array(320)
  vector.set(/user/iu.test(text) ? [1, 0] : [0.6, 0.8])
  return { vector, dims: 320 }
}
const embedderLayer = Layer.succeed(Embedder, {
  limits: { model: "f2llm-v2-80m", maxInputTokens: 512 },
  countTokens: () => Effect.succeed(1),
  embed: (text) => Effect.succeed(embedding(text)),
  batch: (texts) => Effect.succeed(texts.map(embedding)),
  getDevice: Effect.succeed(undefined),
})

const project = (files: Readonly<Record<string, string>> = {}) => {
  const { ref, layer } = silentDisplay()
  const base = testLayer({
    contents: { ".pix/config.json": makeConfigJson(), ...FILES, ...files },
    scannerLayer: ScannerLive,
    embedderLayer,
    displayLayer: layer,
  })
  return { ref, layer: Layer.provideMerge(FindSimilarLive, base) }
}

it.effect("pix similar finds renamed copies and places with a similar meaning", () => {
  const { ref, layer } = project()
  return Effect.gen(function* () {
    yield* run(["src/load.ts:3-9"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toMatchObject({
        root: process.cwd(),
        place: {
          file: "src/load.ts",
          startLine: 3,
          endLine: 9,
          within: { name: "loadUser", startLine: 3, endLine: 9 },
        },
        indexRefresh: { kind: "full" },
        copies: [
          {
            file: "src/other.ts",
            startLine: 2,
            endLine: 8,
            within: { name: "loadTeam" },
            score: 1,
          },
          { file: "test/load.test.ts", startLine: 1, endLine: 7, score: 1 },
        ],
        copyCount: 2,
        related: [{ file: "docs/load.md", score: 1 }, { file: "src/size.ts" }],
      }),
    )
    const lines = (yield* Ref.get(ref)).flatMap((entry) =>
      entry._tag === "text" ? [entry.message] : [],
    )
    expect(lines[0]?.split("\n")).toEqual([
      "src/other.ts:2-8 in loadTeam  100 % equal",
      "test/load.test.ts:1-7 in loadTest  100 % equal",
    ])
    expect(lines[1]?.split("\n")[0]).toBe("docs/load.md:1-3  (score: 1.00)")
  }).pipe(Effect.provide(layer))
})

it.effect("pix similar takes the function around a line, relative to the start directory", () => {
  const { ref, layer } = project()
  return Effect.gen(function* () {
    yield* run(["load.ts:5", "--top", "1", "--ignore-path", "docs/"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toMatchObject({
        place: { file: "src/load.ts", startLine: 3, endLine: 9 },
        copies: [{ file: "src/other.ts" }],
        copyCount: 2,
        related: [{ file: "src/size.ts" }],
      }),
    )
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "1 of 2" })
  }).pipe(Effect.provideService(StartDirectory, `${process.cwd()}/src`), Effect.provide(layer))
})

it.effect("pix similar says why it searches no copies", () => {
  const { ref, layer } = project()
  return Effect.gen(function* () {
    yield* run(["docs/load.md", "--only-path", "src/"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toMatchObject({
        place: { startLine: 1, endLine: 3 },
        copies: [],
        copiesSkipped: "not-code",
        related: [{ file: "src/load.ts" }, { file: "src/other.ts" }, { file: "src/size.ts" }],
      }),
    )
    yield* run(["src/size.ts:1"])
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "too few names" })
  }).pipe(Effect.provide(layer))
})

it.effect.each([
  ["src/missing.ts:3", "is not in the index"],
  ["src/load.ts:3-99", "has only 9 lines"],
])("pix similar rejects %s", ([place, message]) => {
  const { ref, layer } = project()
  return Effect.gen(function* () {
    yield* assertCommandError(run([place!]), ref)
    yield* expectLogEntry(ref, { severity: "error", messageIncludes: message! })
  }).pipe(Effect.provide(layer))
})

const PDF = makePdf([
  ["User guide", "Users are loaded from a file."],
  ["Sizes", "The size is one."],
  ["Teams", "A user belongs to a team."],
])

it.live("pix similar names the pages of a PDF and reads it only for the index", () => {
  const { ref, layer } = project({ "docs/guide.pdf": PDF })
  return Effect.gen(function* () {
    yield* run(["docs/load.md"])
    yield* expectJsonEntry(ref, (data) => {
      expect(data).toHaveProperty(
        "related",
        expect.arrayContaining([
          expect.objectContaining({
            file: "docs/guide.pdf",
            page: 1,
            otherRanges: expect.arrayContaining([expect.objectContaining({ page: 3 })]),
          }),
        ]),
      )
    })
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "Similar to docs/load.md:1-3" })
    expect((yield* Ref.get(ref)).filter(({ _tag }) => _tag === "text")).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("docs/guide.pdf page 1, also 3"),
      }),
    )

    // Another extraction of a PDF would fail now.
    vi.stubEnv("PIX_PARSER_DIR", "/nonexistent")
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()))
    yield* Ref.set(ref, [])
    yield* run(["docs/guide.pdf"])
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "Similar to docs/guide.pdf" })
    yield* expectJsonEntry(ref, (data) => {
      expect(data).toMatchObject({
        place: { file: "docs/guide.pdf", startLine: 1 },
        copies: [],
        copiesSkipped: "not-code",
      })
      expect(data).toHaveProperty("related.0.file", "docs/load.md")
      expect(data).not.toHaveProperty("related.0.page")
    })
  }).pipe(Effect.provide(layer), Effect.scoped)
})

it.live("pix similar rejects lines of a PDF", () => {
  const { layer } = project({ "docs/guide.pdf": PDF })
  return Effect.gen(function* () {
    const error = yield* Effect.flip(
      Effect.flatMap(FindSimilar, ({ find }) =>
        find({ path: "docs/guide.pdf", startLine: 2 }, { top: 5, ignorePaths: [], onlyPaths: [] }),
      ),
    )
    expect(error).toMatchObject({
      _tag: "PlaceError",
      message: expect.stringContaining("name only the file: docs/guide.pdf"),
    })
  }).pipe(Effect.provide(layer))
})
