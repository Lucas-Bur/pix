import { expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"
import { vi } from "vitest"

import { testClipboard } from "../../tests/test-utils/clipboard.js"
import {
  assertCommandError,
  expectJsonEntry,
  expectLogEntry,
  indexFixtures,
  indexSeed,
  makeFailingEmbedder,
  runCommand,
} from "../../tests/test-utils/command.js"
import { makeLargeIndexSeed, TEST_CONFIG_JSON } from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer, type TestIndexSeed } from "../../tests/test-utils/testLayer.js"
import { ClackDisplayLive } from "../display/clack-display.js"
import { JsonDisplayLive } from "../display/json-display.js"
import { ClipboardError } from "../domain/errors.js"
import { Clipboard, ProjectRegistry, ProjectSearch, QueryLog } from "../domain/ports.js"
import { ScannerLive } from "../services/scanner.js"
import { makeQueryCommand } from "./query.js"

const run = runCommand(makeQueryCommand(Layer.empty))
const resultsOf = (data: unknown): readonly Record<string, unknown>[] => {
  const results = (data as { results?: unknown }).results
  expect(Array.isArray(results)).toBe(true)
  return results as readonly Record<string, unknown>[]
}

const runQuery = (
  args: string[],
  contents: FileTree = indexFixtures,
  seed: TestIndexSeed | undefined = contents === indexFixtures ? indexSeed : undefined,
) => {
  const { ref, layer } = silentDisplay()
  return {
    ref,
    effect: run(["query", ...args]).pipe(
      Effect.provide(testLayer({ contents, displayLayer: layer, indexSeed: seed })),
    ),
  }
}

it.effect("pix query --json outputs search results", () => {
  const { ref, effect } = runQuery(["--json", "test query"])
  return Effect.gen(function* () {
    yield* effect
    const entries = yield* Ref.get(ref)
    expect(entries.map(({ _tag }) => _tag)).toContain("spinner")
    yield* expectJsonEntry(ref, (data) => {
      expect(resultsOf(data).length).toBeGreaterThan(0)
    })
  })
})

it.effect.each([
  { mode: "with --json", displayLayer: JsonDisplayLive },
  { mode: "without --json", displayLayer: ClackDisplayLive },
])(
  "pix query $mode logs the search text and the places of the results without source text",
  ({ displayLayer }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const write = vi.spyOn(process.stdout, "write").mockReturnValue(true)
      const query = `test query\na${"🔍".repeat(100)}`
      const output = yield* run(["query", "--context-lines", "1", "--alias", "saved"]).pipe(
        Effect.andThen(Effect.sync(() => write.mock.calls.join(""))),
        Effect.provide(
          testLayer({
            contents: {
              ...indexFixtures,
              ".pix/aliases.json": JSON.stringify({ saved: { query, options: {} } }),
            },
            indexSeed,
            displayLayer: displayLayer.pipe(Layer.provide(Layer.succeed(FileSystem, fs))),
          }),
        ),
        Effect.ensuring(Effect.sync(() => write.mockRestore())),
      )
      const log = yield* fs.readFileString(".pix/logs/events.jsonl")
      expect(log).toContain(JSON.stringify(`Searching for: ${query}`))
      // The terminal gets one short line without half an emoji.
      expect(output.isWellFormed()).toBe(true)
      expect(output.includes("Searching for: test query a🔍")).toBe(
        displayLayer === ClackDisplayLive,
      )
      expect(output).not.toContain(query.slice(11))
      expect(log).toContain("src/a.ts:1-2")
      expect(log).toContain("src/b.ts:1-1")
      expect(log).not.toContain("const")
    }).pipe(Effect.provide(memoryFsLayer({ ".pix/config.json": "{}" }))),
)

it.effect("pix query with --top flag clamps to valid range", () => {
  const { ref, effect } = runQuery(["--json", "--top", "3", "search term"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectJsonEntry(ref, (data) => {
      expect(resultsOf(data).length).toBeLessThanOrEqual(3)
    })
  })
})

it.effect("pix query --json with failing embedder produces error JSON", () => {
  const { ref, layer } = silentDisplay()
  return assertCommandError(run(["query", "--json", "test"]), ref).pipe(
    Effect.provide(
      testLayer({
        contents: indexFixtures,
        indexSeed,
        embedderLayer: makeFailingEmbedder("embed"),
        displayLayer: layer,
      }),
    ),
  )
})

it.effect("pix query --json clamps --top below minimum to 1", () => {
  const { ref, effect } = runQuery(["--json", "--top", "0", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectLogEntry(ref, { severity: "warn", messageIncludes: "clamped" })
    yield* expectJsonEntry(ref, (data) => {
      expect(resultsOf(data).length).toBeLessThanOrEqual(1)
      expect(data).toMatchObject({
        warnings: [{ _tag: "TopKClamped", requested: 0, applied: 1 }],
      })
    })
  })
})

it.effect("pix query --json clamps --top above maximum to 100", () => {
  const largeFixtures: FileTree = {
    ".pix/config.json": TEST_CONFIG_JSON,
  }
  const largeSeed = makeLargeIndexSeed()
  const { ref, effect } = runQuery(
    ["--json", "--no-content", "--top", "200", "test"],
    largeFixtures,
    largeSeed,
  )
  return Effect.gen(function* () {
    yield* effect
    yield* expectLogEntry(ref, { severity: "warn", messageIncludes: "clamped" })
    yield* expectJsonEntry(ref, (data) => {
      expect(resultsOf(data).length).toBeLessThanOrEqual(100)
      expect(data).toMatchObject({
        warnings: [{ _tag: "TopKClamped", requested: 200, applied: 100 }],
      })
    })
  })
})

it.effect("pix query rejects invalid non-negative and positive integer flags", () =>
  Effect.gen(function* () {
    const invalidArgs = [
      ["query", ""],
      ["query", "--context-lines", "-1", "test"],
      ["query", "--max-characters", "0", "test"],
    ]

    for (const args of invalidArgs) {
      const exit = yield* Effect.exit(run(args))
      expect(exit._tag).toBe("Failure")
    }
  }).pipe(Effect.provide(testLayer({}))),
)

it.effect("pix query --json with --context-lines includes context fields", () => {
  const { ref, effect } = runQuery(["--json", "--context-lines", "2", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectJsonEntry(ref, (data) => {
      const results = resultsOf(data)
      if (results.length > 0) {
        const [first] = results
        expect(first).toHaveProperty("score")
        expect(first).toHaveProperty("file")
        expect(first).toHaveProperty("startLine")
        expect(first).toHaveProperty("endLine")
        expect(first).toHaveProperty("text")
      }
    })
  })
})

it.effect("pix query --json on empty index returns empty array", () => {
  const { ref, effect } = runQuery(["--json", "no results"], {})
  return Effect.gen(function* () {
    yield* effect
    const entries = yield* Ref.get(ref)
    expect(entries.some((e) => e._tag === "spinner")).toBe(true)
    yield* expectJsonEntry(ref, (data) => {
      expect(data).toEqual({
        root: process.cwd(),
        indexRefresh: {
          kind: "full",
          processedFiles: 0,
          reusedFiles: 0,
          cacheHits: 0,
          cacheMisses: 0,
        },
        results: [],
      })
    })
  })
})

it.effect("pix query without --json on empty index shows warning", () => {
  const { ref, effect } = runQuery(["nothing"], {})
  return Effect.gen(function* () {
    yield* effect
    const entries = yield* Ref.get(ref)
    expect(entries.some((e) => e._tag === "spinner")).toBe(true)
    expect(entries.some((e) => e._tag === "json")).toBe(true)
    expect(entries.some((e) => e._tag === "log" && e.severity === "warn")).toBe(true)
  })
})

it.effect("pix query without --json outputs formatted results", () => {
  const { ref, effect } = runQuery(["test"])
  return Effect.gen(function* () {
    yield* effect
    const entries = yield* Ref.get(ref)
    expect(entries.some((e) => e._tag === "spinner")).toBe(true)
    expect(entries.some((e) => e._tag === "json")).toBe(true)
    expect(entries.some((e) => e._tag === "text")).toBe(true)
  })
})

it.effect("pix query --copy copies all returned formatted results", () => {
  const { ref: displayRef, layer: displayLayer } = silentDisplay()
  const { ref: clipboardRef, layer: clipboardLayer } = testClipboard()
  return Effect.gen(function* () {
    yield* run(["query", "--copy", "--top", "2", "test"]).pipe(
      Effect.provide(
        testLayer({ contents: indexFixtures, indexSeed, displayLayer, clipboardLayer }),
      ),
    )

    const copied = yield* Ref.get(clipboardRef)
    expect(copied).toContain("#1")
    expect(copied).toContain("src/")
    expect(copied).toContain(":1-")
    expect(copied).toContain("const")
    expect(copied).toContain("#2")
    yield* expectLogEntry(displayRef, { severity: "success", messageIncludes: "Copied 2" })
  })
})

it.effect("pix query --copy prints the results and fails when the clipboard does not work", () => {
  const { ref, layer: displayLayer } = silentDisplay()
  const clipboardLayer = Layer.succeed(Clipboard, {
    copy: () => Effect.fail(new ClipboardError({ message: "Nothing was copied. Install xsel" })),
  })
  return Effect.gen(function* () {
    const error = yield* run(["query", "--copy", "--top", "2", "test"]).pipe(Effect.flip)
    expect(error).toMatchObject({ _tag: "ClipboardError" })

    const entries = yield* Ref.get(ref)
    expect(entries.filter(({ _tag }) => _tag === "text")).toHaveLength(2)
    // After the results, where long source text cannot push it out of view.
    expect(entries.at(-1)).toEqual({
      _tag: "log",
      severity: "error",
      message: "CLIPBOARD_ERROR: Nothing was copied. Install xsel",
    })
    // Two JSON values on stdout would not be valid JSON.
    const json = entries.filter((entry) => entry._tag === "json")
    expect(json).toHaveLength(1)
    expect(json[0]?.data).toMatchObject({
      error: true,
      code: "CLIPBOARD_ERROR",
      message: "Nothing was copied. Install xsel",
      results: [{ rank: 1 }, { rank: 2 }],
    })
  }).pipe(
    Effect.provide(testLayer({ contents: indexFixtures, indexSeed, displayLayer, clipboardLayer })),
  )
})

it.effect("pix query --copy says that nothing was copied when no result fits", () => {
  const { ref, effect } = runQuery(["--copy", "--max-characters", "1", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectLogEntry(ref, { severity: "warn", messageIncludes: "Nothing was copied" })
  })
})

it.effect("pix query --copy with no results does not copy", () => {
  const { ref: displayRef, layer: displayLayer } = silentDisplay()
  const { ref: clipboardRef, layer: clipboardLayer } = testClipboard()
  return Effect.gen(function* () {
    yield* run(["query", "--copy", "--top", "2", "no matches at all"]).pipe(
      Effect.provide(testLayer({ contents: {}, displayLayer, clipboardLayer })),
    )

    const copied = yield* Ref.get(clipboardRef)
    expect(copied).toEqual("")
    const entries = yield* Ref.get(displayRef)
    const hasCopyLog = entries.some(
      (e) => e._tag === "log" && e.severity === "success" && e.message.includes("Copied"),
    )
    expect(hasCopyLog).toBe(false)
    yield* expectLogEntry(displayRef, { severity: "warn", messageIncludes: "Nothing was copied" })
  })
})

const assertQueryFilesFiltered = (args: string[], predicate: (file: string) => boolean) => {
  const { ref, effect } = runQuery(["--json", ...args])
  return Effect.gen(function* () {
    yield* effect
    const entries = yield* Ref.get(ref)
    const jsonEntry = entries.find((e) => e._tag === "json")
    expect(jsonEntry).toBeDefined()
    if (jsonEntry?._tag === "json") {
      const files = resultsOf(jsonEntry.data).map((result) => result.file as string)
      expect(files.every(predicate)).toBe(true)
    }
  })
}

it.effect("pix query --json with --ignore-path excludes matching files", () =>
  assertQueryFilesFiltered(["--ignore-path", "**/*.ts", "test"], (f) => !f.endsWith(".ts")),
)

it.effect("pix query --json with --only-path restricts to matching files", () =>
  assertQueryFilesFiltered(["--only-path", "src/services/**", "test"], (f) =>
    f.startsWith("src/services/"),
  ),
)

it.effect("pix query --json with multiple --ignore-path flags", () =>
  assertQueryFilesFiltered(
    ["--ignore-path", "**/*.ts", "--ignore-path", "**/*.js", "test"],
    (f) => !f.endsWith(".ts") && !f.endsWith(".js"),
  ),
)

it.effect("pix query --root names the project of each result", () => {
  const { ref, layer } = silentDisplay()
  const requests: unknown[] = []
  const projects = Layer.merge(
    Layer.mock(ProjectRegistry, {
      resolve: (name) => Effect.succeed([{ root: `/${name}`, directory: "" }]),
    }),
    Layer.succeed(ProjectSearch, {
      search: (root, request) => {
        requests.push([root, request.onlyPath])
        return Effect.succeed({
          root,
          dense: { model: "test", identity: "test" },
          indexRefresh: {
            kind: "none",
            processedFiles: 0,
            reusedFiles: 0,
            cacheHits: 0,
            cacheMisses: 0,
          },
          results: [
            {
              rank: 1,
              score: 1,
              channels: { dense: root === "/notes" ? 0.9 : 0.1 },
              pathWeight: 1,
              file: "a.md",
              startLine: 1,
              endLine: 2,
              text: "text",
              contextBefore: null,
              contextAfter: null,
            },
          ],
          validationErrors: [],
          warnings: [],
        })
      },
    }),
  )
  return Effect.gen(function* () {
    yield* run(["query", "test", "--root", "api", "-r", "notes", "--include", "*.md"])
    expect(requests).toEqual([
      ["/api", ["*.md"]],
      ["/notes", ["*.md"]],
    ])
    yield* expectJsonEntry(ref, (data) => {
      expect(data).not.toHaveProperty("root")
      expect(data).toMatchObject({ results: [{ root: "/notes", file: "a.md" }, { root: "/api" }] })
      expect(JSON.stringify(data)).not.toContain("channels")
      expect(JSON.stringify(data)).not.toContain("pathWeight")
    })
    const lines = (yield* Ref.get(ref)).flatMap((entry) =>
      entry._tag === "text" ? [entry.message] : [],
    )
    expect(lines[0]).toContain("#1  /notes/a.md:1-2")
  }).pipe(Effect.provide(Layer.merge(testLayer({ displayLayer: layer }), projects)))
})

it.effect("pix query --no-content leaves the text out", () => {
  const { ref, effect } = runQuery(["--json", "--no-content", "--top", "1", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectJsonEntry(ref, (data) => expect(resultsOf(data)[0]).not.toHaveProperty("text"))
  })
})

it.effect("pix query --max-characters truncates the text", () => {
  const { ref, effect } = runQuery(["--json", "--max-characters", "30", "--top", "1", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectJsonEntry(ref, (data) =>
      expect(resultsOf(data)[0]?.text).toMatch(/^export .* \[\.\.\.\]$/u),
    )
    yield* expectLogEntry(ref, {
      severity: "warn",
      messageIncludes: "Output limited to 30 characters, 0 further",
    })
  })
})

it.effect("pix query does not claim that nothing was found when the limit left it out", () => {
  const { ref, effect } = runQuery(["--max-characters", "1", "--top", "1", "test"])
  return Effect.gen(function* () {
    yield* effect
    yield* expectLogEntry(ref, { severity: "warn", messageIncludes: "1 further result(s)" })
    expect(JSON.stringify(yield* Ref.get(ref))).not.toContain("No results found")
  })
})

it.effect("pix query names missing parsers once while it creates the index", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    vi.stubEnv("PIX_PARSER_DIR", "/nonexistent")
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()))
    yield* run(["query", "test"])
    const notices = (yield* Ref.get(ref)).filter(
      (entry) => entry._tag === "log" && entry.message.includes("pix parser add"),
    )
    expect(notices).toHaveLength(1)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": TEST_CONFIG_JSON, "src/a.ts": "export const test = 1" },
        scannerLayer: ScannerLive,
        displayLayer: layer,
      }),
    ),
  )
})

it.effect("pix query logs what was asked and found, without source text", () => {
  const entries: object[] = []
  const { ref, layer: displayLayer } = silentDisplay()
  const layer = testLayer({
    contents: indexFixtures,
    indexSeed,
    displayLayer,
    queryLogLayer: Layer.succeed(QueryLog, {
      append: (entry) => Effect.sync(() => void entries.push(entry)),
    }),
  })
  return Effect.gen(function* () {
    yield* run(["query", "--top", "1", "test"])
    yield* Effect.exit(run(["query", "--alias", "unknown", "test"]))

    expect(entries).toEqual([
      expect.objectContaining({
        client: "cli",
        project: process.cwd(),
        request: { query: "test", top: 1 },
        durationMs: expect.any(Number),
        results: [expect.objectContaining({ rank: 1, channels: expect.any(Object) })],
      }),
      expect.objectContaining({
        request: { query: "test", alias: "unknown" },
        error: expect.stringContaining('Alias "unknown" not found'),
      }),
    ])
    expect(entries[0]).not.toHaveProperty("results.0.text")
    // The unknown alias fails before the search starts.
    const searches = (yield* Ref.get(ref)).filter(
      (entry) => entry._tag === "spinner" && entry.message === "Searching...",
    )
    expect(searches).toHaveLength(1)
  }).pipe(Effect.provide(layer))
})
