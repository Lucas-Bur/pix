import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import { vi } from "vitest"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { makePdf } from "../../tests/test-utils/pdf.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { Scanner } from "../domain/ports.js"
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
