import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"

import { ExtractionFailed, UnreadableFile, UnsupportedFormat } from "../../domain/errors.js"
import type { AllProcessorErrors } from "../../domain/errors.js"
import { PdfParser, type ExtractedText } from "../../domain/ports.js"
import { contentHash } from "../content-hash.js"
import { joinPages } from "../pdf-pages.js"

/**
 * A function that turns a file path into its text content (or fails for unsupported formats).
 * `known` is the text of the last extraction.
 */
export type FileProcessor = (
  file: string,
  known?: ExtractedText,
) => Effect.Effect<ExtractedText, AllProcessorErrors, FileSystem | PdfParser>

const extractionFailed = (file: string) => (cause: unknown) =>
  new ExtractionFailed({
    message: `Failed to read file for extraction: ${file}`,
    file,
    cause,
  })

/** Reads a file as text. Default processor for code / config / doc extensions. */
export const identityProcessor: FileProcessor = (file) =>
  FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(file)),
    Effect.map((text) => ({ text, contentHash: contentHash(text) })),
    Effect.mapError(extractionFailed(file)),
  )

/** Readers accept some other data in front of the header. */
const isPdf = (bytes: Uint8Array): boolean => Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")

/** Extracts the text of a PDF, unless its bytes are the same as for `known`. */
export const pdfProcessor: FileProcessor = Effect.fnUntraced(function* (file, known) {
  const fs = yield* FileSystem
  const bytes = yield* fs.readFile(file).pipe(Effect.mapError(extractionFailed(file)))
  const hash = contentHash(bytes)
  if (known?.contentHash === hash) return known
  // The parser would hand other formats to LibreOffice.
  if (!isPdf(bytes)) return yield* new UnreadableFile({ message: "The file is not a PDF", file })
  const pages = yield* (yield* PdfParser).parse(file, bytes)
  if (!pages.some((page) => /\S/u.test(page))) {
    return yield* new UnreadableFile({
      message: "The PDF contains no text. pix does not recognize text in scanned pages",
      file,
    })
  }
  return { text: joinPages(pages), contentHash: hash }
})

/** Returns an effect that always fails with UnsupportedFormat. Used for binary / opt-out extensions. */
export const skipProcessor = (extension: string) => {
  const error = new UnsupportedFormat({
    message: `Unsupported file type: ${extension}`,
    extension,
  })
  return (_file: string): Effect.Effect<never, UnsupportedFormat> => Effect.fail(error)
}
