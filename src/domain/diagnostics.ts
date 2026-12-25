import { Schema } from "effect"

import { ParserNameSchema, type ParserName } from "./parsers.js"

/** Runtime schema for one indexing diagnostic retained with the active snapshot. */
export const IndexDiagnosticSchema = Schema.Struct({
  kind: Schema.Literals(["skipped-file", "skipped-secret", "skipped-chunk", "parser-fallback"]),
  file: Schema.String,
  message: Schema.String,
  /** Parser that the file needs and that was missing or did not load. */
  parser: Schema.optional(ParserNameSchema),
  /** Reading the file reached a limit. `pix index` tries it again, a query does not. */
  hitLimit: Schema.optional(Schema.Boolean),
  startLine: Schema.optional(Schema.Finite),
  endLine: Schema.optional(Schema.Finite),
  model: Schema.optional(Schema.String),
  actualTokens: Schema.optional(Schema.Finite),
  limit: Schema.optional(Schema.Finite),
})

/** Message of the diagnostic for a file whose type pix does not index. */
export const UNKNOWN_FILE_TYPE = "unknown extension"

/** Diagnostic emitted while indexing without aborting the complete refresh. */
export type IndexDiagnostic = typeof IndexDiagnosticSchema.Type

/** Parser that is not installed, and the number of indexed files that need it. */
export const MissingParserSchema = Schema.Struct({
  parser: ParserNameSchema,
  files: Schema.Finite,
})

/** Parser that is not installed, and the number of indexed files that need it. */
export type MissingParser = typeof MissingParserSchema.Type

/** Add up the files per parser, most files first. */
export const sumMissingParsers = (entries: readonly MissingParser[]): readonly MissingParser[] => {
  const counts = new Map<ParserName, number>()
  for (const { parser, files } of entries) counts.set(parser, (counts.get(parser) ?? 0) + files)
  return [...counts]
    .map(([parser, files]) => ({ parser, files }))
    .sort((left, right) => right.files - left.files)
}

/** Count the files per parser that they need but were indexed without. */
export const countNeededParsers = (
  diagnostics: readonly Pick<IndexDiagnostic, "parser">[],
): readonly MissingParser[] =>
  sumMissingParsers(diagnostics.flatMap(({ parser }) => (parser ? [{ parser, files: 1 }] : [])))
