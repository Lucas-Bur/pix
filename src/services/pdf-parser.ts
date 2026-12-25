import { spawn } from "node:child_process"

import { Effect, Layer, Option, Schema } from "effect"

import { ExtractionFailed, UnreadableFile } from "../domain/errors.js"
import { PdfParser } from "../domain/ports.js"
import { bindingPath, isParserInstalled } from "../lib/parsing/load-parser.js"

/** Pages per message. More need more memory: 2,134 pages took 254 MB with 50 and 1,156 MB at once. */
const BATCH_PAGES = 50

/** Limits after which a PDF counts as unreadable. */
const LIMITS = {
  /** Time for one batch. Normal ones take under a second. */
  timeoutMs: 60_000,
  /** Memory of the process. Normal PDFs need under 300 MB. */
  memoryBytes: 2 * 1024 ** 3,
}

/** A page without text. PDFium repairs the missing parts of the file. */
const EMPTY_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj
trailer<</Root 1 0 R>>`

/**
 * Program of the process that reads one PDF. A damaged file can crash or block native code, so it
 * never runs inside pix. Text recognition stays off, because it downloads its models on its own.
 */
const PROGRAM = `
process.once("disconnect", () => process.kill(process.pid, "SIGKILL"))
setInterval(() => {
  if (process.memoryUsage.rss() > Number(process.argv[2])) {
    process.send({ tooMuchMemory: true }, () => process.kill(process.pid, "SIGKILL"))
  }
}, 100)
const sendError = (error) => process.send({ error: String(error?.message ?? error) })
const open = (bytes) => {
  const { LiteParse } = require(process.argv[1])
  const parser = new LiteParse({
    ocrEnabled: false,
    outputFormat: "markdown",
    imageMode: "off",
    extractLinks: false,
    continueOnPageError: true,
    maxPages: 1_000_000,
    quiet: true,
  })
  return parser.openBatchSession(Buffer.from(bytes), ${BATCH_PAGES})
}
process.once("message", async (bytes) => {
  // The module loads PDFium only with the first PDF, so a readable one tells whether both work.
  try {
    await open(${JSON.stringify(EMPTY_PDF)})
  } catch (error) {
    return sendError(error)
  }
  process.send({ ready: true })
  try {
    const session = await open(bytes)
    for (let batch; (batch = await session.nextBatch()); ) {
      process.send({ pages: batch.result.pages.map(({ pageNum, markdown }) => ({ page: pageNum, text: markdown })) })
    }
    process.send({ pageCount: session.totalPages })
  } catch (error) {
    sendError(error)
  }
})
`

const decodeMessage = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ ready: Schema.Literal(true) }),
    Schema.Struct({ tooMuchMemory: Schema.Literal(true) }),
    Schema.Struct({
      pages: Schema.Array(Schema.Struct({ page: Schema.Int, text: Schema.String })),
    }),
    Schema.Struct({ pageCount: Schema.Int }),
    Schema.Struct({ error: Schema.String }),
  ]),
)

/** Settings of the native module that would load other libraries or models than the pinned ones. */
const IGNORED_ENVIRONMENT = { LITEPARSE_TABLE_MODEL: undefined, PDFIUM_LIB_PATH: undefined }

const describeError = (error: string): string => {
  if (error.includes("password required")) return "The PDF is encrypted and needs a password"
  if (error.includes("invalid PDF format")) return "The PDF is damaged"
  return `The PDF could not be read: ${error}`
}

/** Read the pages of a PDF as Markdown with the native module at `module`, in a process of its own. */
export const readPdf = (
  module: string,
  file: string,
  bytes: Uint8Array,
  { timeoutMs, memoryBytes } = LIMITS,
): Effect.Effect<readonly string[], UnreadableFile | ExtractionFailed> =>
  Effect.callback((resume) => {
    const texts = new Map<number, string>()
    let isReady = false
    const child = spawn(
      process.execPath,
      ["--input-type=commonjs", "--eval", PROGRAM, "--", module, String(memoryBytes)],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
        env: { ...process.env, ...IGNORED_ENVIRONMENT },
        windowsHide: true,
      },
    )
    const stop = () => {
      clearTimeout(timer)
      child.kill("SIGKILL")
    }
    /** A parser that does not start says nothing about the PDF, so the file is read again later. */
    const fail = (message: string, options?: { readonly hitLimit: boolean }) => {
      stop()
      resume(
        Effect.fail(
          isReady
            ? new UnreadableFile({ message, file, ...options })
            : new ExtractionFailed({
                message: `The PDF parser does not start. Run pix parser add pdf to repair it. ${message}`,
                file,
              }),
        ),
      )
    }
    const timer = setTimeout(
      () => fail(`The PDF needs more than ${timeoutMs / 1000} seconds`, { hitLimit: true }),
      timeoutMs,
    )
    child.on("message", (data) => {
      timer.refresh()
      const message = Option.getOrElse(decodeMessage(data), () => ({ error: "unexpected result" }))
      if ("ready" in message) isReady = true
      else if ("tooMuchMemory" in message) fail("The PDF needs too much memory", { hitLimit: true })
      else if ("error" in message) fail(isReady ? describeError(message.error) : message.error)
      else if ("pages" in message) for (const { page, text } of message.pages) texts.set(page, text)
      else {
        const pages = Array.from({ length: message.pageCount }, (_, index) => index + 1)
        stop()
        resume(Effect.succeed(pages.map((page) => texts.get(page) ?? "")))
      }
    })
    child.once("exit", (code, signal) =>
      // The system kills a process with SIGKILL when memory runs out.
      fail(`The PDF parser crashed (${signal ?? `exit code ${code}`})`, {
        hitLimit: signal === "SIGKILL",
      }),
    )
    child.once("error", (cause) => fail(cause.message))
    // Sending to a child that already ended fails, but its exit tells the reason.
    child.send(bytes, () => {})
    return Effect.sync(stop)
  })

/** Fail unless the installed parser reads a small PDF. */
export const checkPdfParser = (timeoutMs = LIMITS.timeoutMs) =>
  readPdf(bindingPath("pdf"), "test.pdf", new TextEncoder().encode(EMPTY_PDF), {
    ...LIMITS,
    timeoutMs,
  })

/** PDF parser that the user installed with `pix parser add pdf`. */
export const PdfParserLive = Layer.succeed(PdfParser, {
  parse: (file, bytes) =>
    Effect.suspend(() =>
      isParserInstalled("pdf")
        ? readPdf(bindingPath("pdf"), file, bytes)
        : Effect.fail(
            new UnreadableFile({
              message: "The parser for PDF documents is not installed",
              file,
              parser: "pdf",
            }),
          ),
    ),
})
