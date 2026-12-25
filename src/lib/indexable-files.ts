import { parserOf, type ParserName } from "../domain/parsers.js"
import type { ScannedFile } from "../domain/ports.js"
import { getExtension } from "./config/extension.js"
import { formatBytes } from "./formatting/search-output.js"
import type { ExtensionEntry } from "./registry.js"

/** PDFs contain images, so their size says little about the amount of text. */
const MAX_PDF_BYTES = 100 * 1024 ** 2

/** Whether a file is a PDF according to its name. */
export const isPdf = (file: string): boolean => getExtension(file) === ".pdf"

interface FileClassification {
  readonly knownFiles: ScannedFile[]
  readonly unknownFiles: string[]
  /** Files above the limit for their type, and what the user can do. */
  readonly largeFiles: { readonly path: string; readonly message: string }[]
}

/** Why a file is too large, or `undefined` when it is not. */
const sizeProblem = ({ path, size }: ScannedFile, maxFileBytes: number): string | undefined => {
  const limit = isPdf(path) ? Math.max(MAX_PDF_BYTES, maxFileBytes) : maxFileBytes
  if (size <= limit) return undefined
  const setting = isPdf(path)
    ? " for PDF files. A higher maxFileBytes in .pix/config.json raises it"
    : " (maxFileBytes in .pix/config.json)"
  return `${formatBytes(size)} exceed the limit of ${formatBytes(limit)}${setting}`
}

/** Separate the files that pix indexes from those of an unknown type and those above the limit. */
export const classifyFiles = (
  files: readonly ScannedFile[],
  extensionRegistry: Readonly<Record<string, ExtensionEntry>>,
  skipExtensions: ReadonlySet<string>,
  maxFileBytes: number,
): FileClassification => {
  const knownFiles: ScannedFile[] = []
  const unknownFiles: string[] = []
  const largeFiles: FileClassification["largeFiles"] = []

  for (const file of files) {
    const ext = getExtension(file.path)
    // The registry also has entries for skipped extensions, so it cannot tell them from known ones.
    if (skipExtensions.has(ext)) continue
    const message = sizeProblem(file, maxFileBytes)
    if (!extensionRegistry[ext] && !file.isScript) unknownFiles.push(file.path)
    else if (message !== undefined) largeFiles.push({ path: file.path, message })
    else knownFiles.push(file)
  }

  return { knownFiles, unknownFiles, largeFiles }
}

/** Parser that pix needs to split a file along its syntax, or to read it at all. */
export const parserForFile = (
  file: string,
  extensionRegistry: Readonly<Record<string, ExtensionEntry>>,
): ParserName | undefined => {
  const entry = extensionRegistry[getExtension(file)]
  return entry?.grammar ? parserOf(entry.grammar) : entry?.parser
}
