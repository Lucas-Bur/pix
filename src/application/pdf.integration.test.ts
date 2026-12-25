import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import { vi } from "vitest"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { makePdf } from "../../tests/test-utils/pdf.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { Scanner } from "../domain/ports.js"
import { bindingPath } from "../lib/parsing/load-parser.js"
import { ScannerLive } from "../services/scanner.js"
import { BenchProject } from "./bench-project.js"
import { IndexProject } from "./index-project.js"
import { QueryProject } from "./query-project.js"

const MANUAL = makePdf([
  ["Installation", "Mount the pump on a level floor."],
  ["Maintenance", "Replace the gasket every winter.", "Drain the oil first."],
  ["Warranty", "The gasket is not covered."],
])

const project = (contents: Record<string, string>) =>
  testLayer({
    contents: { ".pix/config.json": makeConfigJson(), ...contents },
    scannerLayer: ScannerLive,
  })

/** Hide the installed parsers until the end of the test. */
const withoutParsers = Effect.acquireRelease(
  Effect.sync(() => vi.stubEnv("PIX_PARSER_DIR", "/nonexistent")),
  () => Effect.sync(() => vi.unstubAllEnvs()),
)

it.live("finds the page of a PDF and shows its text without reading the PDF again", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const { queryProject } = yield* QueryProject
    expect(yield* index.index()).toMatchObject({ processedFiles: 2, diagnostics: [] })

    yield* withoutParsers
    const { results } = yield* queryProject("replace the gasket in winter", { groupByFile: true })
    expect(results[0]).toMatchObject({
      file: "docs/pump.pdf",
      page: 2,
      text: expect.stringContaining("every winter"),
      otherRanges: expect.arrayContaining([expect.objectContaining({ page: 3 })]),
    })
    expect(results[0]).not.toHaveProperty("within")
    expect(results.find(({ file }) => file === "notes.md")).not.toHaveProperty("page")

    const [match] = (yield* queryProject("winter", { contextLines: 100, onlyPaths: ["*.pdf"] }))
      .results
    expect(match?.page).toBe(2)
    expect(`${match?.contextBefore}${match?.contextAfter}`).not.toMatch(/Mount|Warranty/u)
  }).pipe(
    Effect.provide(
      project({ "docs/pump.pdf": MANUAL, "notes.md": "# Winter\n\nCall the plumber." }),
    ),
    Effect.scoped,
  ),
)

it.live("takes over an unchanged PDF and drops a deleted one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const sql = yield* SqlClient.SqlClient
    const index = yield* IndexProject
    yield* index.index()
    yield* withoutParsers
    yield* fs.utimes("pump.pdf", 1, 1)
    expect(yield* index.index()).toMatchObject({
      refresh: "incremental",
      processedFiles: 0,
      reusedFiles: 1,
      diagnostics: [],
    })
    expect(yield* sql`SELECT file FROM document_texts`).toHaveLength(1)

    yield* fs.remove("pump.pdf")
    yield* index.index()
    expect(yield* sql`SELECT file FROM document_texts`).toHaveLength(0)
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL })), Effect.scoped),
)

it.live("names PDFs without their parser and reads them after its installation", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* withoutParsers
        expect(yield* index.index()).toMatchObject({
          missingParsers: [{ parser: "pdf", files: 1 }],
          diagnostics: [{ kind: "skipped-file", file: "pump.pdf", parser: "pdf" }],
        })
        expect((yield* index.index()).refresh).toBe("none")
      }),
    )
    expect(yield* index.index()).toMatchObject({
      processedFiles: 1,
      diagnostics: [],
      missingParsers: [],
    })
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL }))),
)

it.live("names PDFs without readable text once and indexes the other files", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const { diagnostics, status } = yield* index.index()
    expect(diagnostics).toMatchObject([
      { kind: "skipped-file", file: "damaged.pdf", message: "The PDF is damaged" },
      { kind: "skipped-file", file: "page.pdf", message: "The file is not a PDF" },
      {
        kind: "skipped-file",
        file: "scan.pdf",
        message: expect.stringContaining("contains no text"),
      },
    ])
    expect(status.files).toBe(1)
    expect((yield* index.index()).refresh).toBe("none")
  }).pipe(
    Effect.provide(
      project({
        "damaged.pdf": "%PDF-1.7\nnothing else",
        "page.pdf": "<html>Log in first</html>",
        "scan.pdf": makePdf([[], []]),
        "pump.pdf": MANUAL,
      }),
    ),
  ),
)

it.live("does not keep the text of a PDF with a secret", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { diagnostics } = yield* (yield* IndexProject).index()
    expect(diagnostics).toMatchObject([{ kind: "skipped-secret", file: "keys.pdf" }])
    expect(yield* sql`SELECT file FROM document_texts`).toHaveLength(0)
  }).pipe(
    Effect.provide(project({ "keys.pdf": makePdf([["Access", `AKIA${"ABCDEFGH".repeat(2)}`]]) })),
  ),
)

it.live("limits the size of PDFs separately from text files", () =>
  Effect.gen(function* () {
    const { diagnostics } = yield* (yield* IndexProject).index()
    expect(diagnostics).toMatchObject([
      { file: "big.md", message: expect.stringContaining("maxFileBytes") },
      { file: "huge.pdf", message: expect.stringContaining("limit of 100.0 MB for PDF files") },
    ])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson(), "pump.pdf": MANUAL },
        scannerLayer: Layer.succeed(Scanner, {
          scanFiles: () =>
            Effect.succeed({
              files: [
                { path: "big.md", mtimeMs: 1, size: 2 * 1024 ** 2 },
                { path: "huge.pdf", mtimeMs: 1, size: 200 * 1024 ** 2 },
                { path: "pump.pdf", mtimeMs: 1, size: 2 * 1024 ** 2 },
              ],
              skipped: [],
              excludedRepositories: [],
            }),
        }),
      }),
    ),
  ),
)

it.live("measures a project whose PDFs are not readable", () =>
  Effect.gen(function* () {
    yield* withoutParsers
    const { dense } = yield* (yield* BenchProject).bench({
      batchSizes: [1],
      sparseBatchSizes: [1],
      warmup: 0,
      measureBatches: 1,
      timeout: 10,
    })
    expect(dense.batchSize).toBe(1)
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL, "notes.md": "# Winter" })), Effect.scoped),
)

it.live("reads a PDF again when it was replaced by one of the same size", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const index = yield* IndexProject
    const { queryProject } = yield* QueryProject
    yield* index.index()
    yield* fs.writeFileString("pump.pdf", MANUAL.replace("winter", "summer"))
    yield* fs.utimes("pump.pdf", 1, 1)
    expect(yield* index.index()).toMatchObject({ processedFiles: 1, reusedFiles: 0 })
    const { results } = yield* queryProject("replace the gasket in summer")
    expect(results[0]).toMatchObject({ page: 2, text: expect.stringContaining("every summer") })
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL }))),
)

/** Install a parser made of the given code instead of the real one. */
const withParser = (code: string) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "pix-pdf-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    yield* Effect.acquireRelease(
      Effect.sync(() => vi.stubEnv("PIX_PARSER_DIR", directory)),
      () => Effect.sync(() => vi.unstubAllEnvs()),
    )
    const module = bindingPath("pdf")
    mkdirSync(module, { recursive: true })
    writeFileSync(join(module, "index.js"), code)
  })

it.live("reads PDFs after a damaged parser was repaired", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* withParser('throw new Error("file too short")')
        const [diagnostic] = (yield* index.index()).diagnostics
        expect(diagnostic?.message).toMatch(/Run pix parser add pdf .*file too short/u)
      }),
    )
    expect(yield* index.index({ brief: true })).toMatchObject({
      processedFiles: 1,
      diagnostics: [],
    })
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL }))),
)

it.live("tries a PDF that reached a limit again with pix index, but not for a query", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* withParser(
          `let calls = 0
          exports.LiteParse = class {
            openBatchSession() { if (calls++ > 0) process.kill(process.pid, "SIGKILL") }
          }`,
        )
        expect((yield* index.index()).diagnostics).toMatchObject([{ hitLimit: true }])
      }),
    )
    expect((yield* index.index({ brief: true })).refresh).toBe("none")
    expect(yield* index.index()).toMatchObject({ processedFiles: 1, diagnostics: [] })
    expect((yield* index.index()).refresh).toBe("none")
  }).pipe(Effect.provide(project({ "pump.pdf": MANUAL }))),
)

it.live("reads at most two PDFs at the same time", () =>
  Effect.gen(function* () {
    // Every parser process counts how many of them run.
    yield* withParser(`
      const { readdirSync, rmSync, writeFileSync } = require("node:fs")
      let calls = 0
      exports.LiteParse = class {
        async openBatchSession() {
          if (calls++ === 0) return
          const own = __dirname + "/" + process.pid + ".running"
          writeFileSync(own, "")
          await new Promise((done) => setTimeout(done, 200))
          const text = readdirSync(__dirname).filter((name) => name.endsWith(".running")).length + " running"
          rmSync(own)
          const batches = [{ result: { pages: [{ pageNum: 1, markdown: text }] } }]
          return { totalPages: 1, nextBatch: async () => batches.shift() }
        }
      }`)
    yield* (yield* IndexProject).index()
    const { results } = yield* (yield* QueryProject).queryProject("running")
    expect(results).toHaveLength(6)
    expect(results.map(({ text }) => text)).toContain("2 running")
    for (const { text } of results) expect(text).toMatch(/^[12] running$/u)
  }).pipe(
    Effect.provide(
      project(Object.fromEntries(Array.from({ length: 6 }, (_, id) => [`${id}.pdf`, MANUAL]))),
    ),
    Effect.scoped,
  ),
)
