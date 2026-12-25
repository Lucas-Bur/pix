import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { vi } from "vitest"

import { makePdf } from "../../tests/test-utils/pdf.js"
import { PdfParser } from "../domain/ports.js"
import { PdfParserLive, readPdf } from "./pdf-parser.js"

const directory = mkdtempSync(join(tmpdir(), "pix-pdf-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const bytes = (text: string) => new TextEncoder().encode(text)

const limits = { timeoutMs: 2000, memoryBytes: 250 * 1024 ** 2 }

/** Replace the native module with one that runs the given code for every PDF after the test one. */
const fakeModule = (name: string, code: string): string => {
  const file = join(directory, `${name}.cjs`)
  writeFileSync(
    file,
    `let calls = 0
    exports.LiteParse = class { async openBatchSession() { if (calls++ > 0) { ${code} } } }`,
  )
  return file
}

it.live("reads the text of each page", () =>
  Effect.gen(function* () {
    // Lines that only differ in a number would count as page headers, which the parser leaves out.
    const word = (index: number) => index.toString(2).replaceAll("0", "ba").replaceAll("1", "du")
    const pages = Array.from({ length: 60 }, (_, index) => [`${word(index)} describes itself`])
    const parser = yield* PdfParser
    const texts = yield* parser.parse("manual.pdf", bytes(makePdf([...pages, []])))
    expect(texts.map((text) => text.trim())).toEqual([...pages.flat(), ""])
  }).pipe(Effect.provide(PdfParserLive)),
)

it.live("names a damaged PDF", () =>
  Effect.gen(function* () {
    const parser = yield* PdfParser
    const error = yield* Effect.flip(parser.parse("a.pdf", bytes("%PDF-1.4\nnothing else")))
    expect(error).toMatchObject({ _tag: "UnreadableFile", message: "The PDF is damaged" })
  }).pipe(Effect.provide(PdfParserLive)),
)

it.effect("names the parser when it is not installed", () =>
  Effect.gen(function* () {
    vi.stubEnv("PIX_PARSER_DIR", join(directory, "empty"))
    const error = yield* Effect.flip((yield* PdfParser).parse("a.pdf", bytes(makePdf([["a"]]))))
    expect(error).toMatchObject({ _tag: "UnreadableFile", parser: "pdf" })
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())), Effect.provide(PdfParserLive)),
)

it.live.each([
  ["crash", "process.abort()", "The PDF parser crashed"],
  ["hang", "for (;;);", "The PDF needs more than 2 seconds"],
  [
    "memory",
    "this.memory = Buffer.alloc(300 * 1024 ** 2, 1); return new Promise(() => {})",
    "too much memory",
  ],
  ["encrypted", 'throw new Error("PDF error: password required")', "encrypted"],
  ["unknown", 'throw new Error("no space")', "The PDF could not be read: no space"],
  ["unexpected", "process.send({ pages: 1 })", "unexpected result"],
] as const)("survives a parser that ends with: %s", ([name, code, message]) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(readPdf(fakeModule(name, code), "a.pdf", bytes(""), limits))
    expect(error).toMatchObject({ _tag: "UnreadableFile", file: "a.pdf" })
    expect(error.message).toContain(message)
  }),
)

it.live.each([
  ["hang", true],
  ["memory", true],
  ["crash", false],
] as const)("tells whether a file reached a limit: %s", ([name, hitLimit]) =>
  Effect.gen(function* () {
    const module = join(directory, `${name}.cjs`)
    const error = yield* Effect.flip(readPdf(module, "a.pdf", bytes(""), limits))
    expect(error).toHaveProperty("hitLimit", hitLimit)
  }),
)

it.live.each([
  ["missing", undefined, "Cannot find module"],
  ["crashing", "process.abort()", "crashed"],
  ["blocking", "for (;;);", "more than 2 seconds"],
  [
    "without-pdfium",
    'exports.LiteParse = class { async openBatchSession() { throw new Error("no libpdfium") } }',
    "no libpdfium",
  ],
] as const)(
  "allows another attempt after a parser that does not start: %s",
  ([name, code, cause]) =>
    Effect.gen(function* () {
      const module = join(directory, `start-${name}.cjs`)
      if (code !== undefined) writeFileSync(module, code)
      const error = yield* Effect.flip(readPdf(module, "a.pdf", bytes(""), limits))
      expect(error._tag).toBe("ExtractionFailed")
      expect(error.message).toContain("pix parser add pdf")
      expect(error.message).toContain(cause)
    }),
)

it.live("allows another attempt when no process can start", () =>
  Effect.gen(function* () {
    vi.stubGlobal(
      "process",
      Object.create(process, { execPath: { value: join(directory, "no-node") } }),
    )
    const error = yield* Effect.flip(readPdf("module", "a.pdf", bytes("")))
    expect(error._tag).toBe("ExtractionFailed")
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
)
