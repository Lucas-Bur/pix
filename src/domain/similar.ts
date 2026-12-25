import { Schema } from "effect"

import { QueryOutputSchema, QueryResultFields, type LineRange } from "./query.js"

/** Part of a file that similar places are searched for. */
export interface Place {
  /** Path as the caller wrote it, relative to the start directory. */
  readonly path: string
  /** Missing for a whole file. */
  readonly startLine?: number
  /** Missing for a single line, which stands for the declaration around it. */
  readonly endLine?: number
}

const PLACE = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/u

/** Read `FILE`, `FILE:LINE`, or `FILE:START-END`. Returns `null` for lines that make no range. */
export const parsePlace = (text: string): Place | null => {
  const [, path, start, end] = PLACE.exec(text) ?? []
  if (path === undefined) return null
  if (start === undefined) return { path }
  const startLine = Number(start)
  if (startLine < 1) return null
  if (end === undefined) return { path, startLine }
  const endLine = Number(end)
  return endLine < startLine ? null : { path, startLine, endLine }
}

/** Whether two line ranges share a line. */
export const overlaps = (left: LineRange, right: LineRange): boolean =>
  left.startLine <= right.endLine && right.startLine <= left.endLine

const { file, page, startLine, endLine, within, otherRanges } = QueryResultFields

const CopySchema = Schema.Struct({
  file,
  startLine,
  endLine,
  within,
  /** Share of equal structure, from 0 to 1. */
  score: Schema.Finite,
})

const RelatedSchema = Schema.Struct({
  file,
  page,
  startLine,
  endLine,
  within,
  otherRanges,
  /** Cosine similarity of the Dense vectors. Its scale depends on the model. */
  score: Schema.Finite,
})

const SimilarResultSchema = Schema.Struct({
  root: Schema.String,
  /**
   * The searched place. A single line was replaced by the declaration around it. A PDF is always
   * searched as a whole, and its lines count the extracted text.
   */
  place: Schema.Struct({ file, startLine, endLine, within }),
  indexRefresh: QueryOutputSchema.fields.indexRefresh,
  /** Places with the same structure, best first. Names and values can differ. */
  copies: Schema.Array(CopySchema),
  /** Number of copies found, also of those that `--top` left out. */
  copyCount: Schema.Finite,
  /** Why no copies were searched. */
  copiesSkipped: Schema.optionalKey(Schema.Literals(["not-code", "too-short"])),
  /** Other places with a similar meaning, best first. */
  related: Schema.Array(RelatedSchema),
})

/** Result of `pix similar`. The two lists have different scores and are never mixed. */
export type SimilarResult = typeof SimilarResultSchema.Type
