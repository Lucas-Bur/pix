import { parserOf, type ParserName } from "../domain/parsers.js"
import type { ScannedFile } from "../domain/ports.js"
import { getExtension } from "./config/extension.js"
import type { ExtensionEntry } from "./registry.js"

interface FileClassification {
  readonly knownFiles: ScannedFile[]
  readonly unknownFiles: string[]
  readonly largeFiles: ScannedFile[]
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
  const largeFiles: ScannedFile[] = []

  for (const file of files) {
    const ext = getExtension(file.path)
    // The registry also has entries for skipped extensions, so it cannot tell them from known ones.
    if (skipExtensions.has(ext)) continue
    if (!extensionRegistry[ext] && !file.isScript) unknownFiles.push(file.path)
    else if (file.size > maxFileBytes) largeFiles.push(file)
    else knownFiles.push(file)
  }

  return { knownFiles, unknownFiles, largeFiles }
}

/** Parser that pix needs to split a file along its syntax. */
export const parserForFile = (
  file: string,
  extensionRegistry: Readonly<Record<string, ExtensionEntry>>,
): ParserName | undefined => {
  const grammar = extensionRegistry[getExtension(file)]?.grammar
  return grammar ? parserOf(grammar) : undefined
}
