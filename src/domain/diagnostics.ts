import { Schema } from "effect"

import { ParserNameSchema, type ParserName } from "./parsers.js"

/** Runtime schema for one indexing diagnostic retained with the active snapshot. */
export const IndexDiagnosticSchema = Schema.Struct({
  kind: Schema.Literals(["skipped-file", "skipped-secret", "skipped-chunk", "parser-fallback"]),
  file: Schema.String,
  message: Schema.String,
  /** Parser to install, so that the file is split along its functions and classes. */
  parser: Schema.optional(ParserNameSchema),
  startLine: Schema.optional(Schema.Finite),
  endLine: Schema.optional(Schema.Finite),
  model: Schema.optional(Schema.String),
  actualTokens: Schema.optional(Schema.Finite),
  limit: Schema.optional(Schema.Finite),
})

/** Diagnostic emitted while indexing without aborting the complete refresh. */
export type IndexDiagnostic = typeof IndexDiagnosticSchema.Type

/** Parser that is not installed, and the number of indexed files that need it. */
export const MissingParserSchema = Schema.Struct({
  parser: ParserNameSchema,
  files: Schema.Finite,
})

/** Parser that is not installed, and the number of indexed files that need it. */
export type MissingParser = typeof MissingParserSchema.Type

/** Count the files that are split along lines because of a missing parser, most files first. */
export const missingParsers = (
  diagnostics: readonly Pick<IndexDiagnostic, "parser">[],
): readonly MissingParser[] => {
  const counts = new Map<ParserName, number>()
  for (const { parser } of diagnostics) {
    if (parser) counts.set(parser, (counts.get(parser) ?? 0) + 1)
  }
  return [...counts]
    .map(([parser, files]) => ({ parser, files }))
    .sort((left, right) => right.files - left.files)
}
