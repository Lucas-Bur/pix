import { Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"

import { FindSimilar } from "../application/find-similar.js"
import { PositiveIntSchema } from "../domain/numeric.js"
import { Display } from "../domain/ports.js"
import type { EnclosingDeclaration, LineRange } from "../domain/query.js"
import { parsePlace, type SimilarResult } from "../domain/similar.js"
import { reportError } from "../lib/errors/error-format.js"
import { isPdf } from "../lib/indexable-files.js"

/** Location with the declaration that it is or belongs to. A PDF has pages instead of lines. */
const formatLocation = ({
  file,
  page,
  startLine,
  endLine,
  within,
}: LineRange & {
  readonly file: string
  readonly page?: number | undefined
  readonly within?: EnclosingDeclaration | undefined
}): string => {
  if (page !== undefined) return `${file} page ${page}`
  const isWhole = within?.startLine === startLine && within.endLine === endLine
  const name = within
    ? ` in ${within.name}${isWhole ? "" : ` (${within.startLine}-${within.endLine})`}`
    : ""
  return `${file}:${startLine}-${endLine}${name}`
}

const formatCopy = (copy: SimilarResult["copies"][number]): string =>
  `${formatLocation(copy)}  ${Math.round(copy.score * 100)} % equal`

const formatRelated = ({
  otherRanges = [],
  ...related
}: SimilarResult["related"][number]): string => {
  const others = otherRanges
    .map((range) => range.page ?? `${range.startLine}-${range.endLine}`)
    .join(", ")
  return `${formatLocation(related)}${others && `, also ${others}`}  (score: ${related.score.toFixed(2)})`
}

const SKIPPED = {
  "not-code": "Pix compares the structure of code only, not of documents and data",
  "too-short":
    "Apart from imports and strings, the place has too few names and operators. Unrelated code has the same structure then",
} as const

const describeCopies = ({ copies, copyCount, copiesSkipped }: SimilarResult): string => {
  if (copiesSkipped) return `Same structure: not searched. ${SKIPPED[copiesSkipped]}`
  if (copyCount === 0) return "Same structure: no place found"
  return copyCount > copies.length
    ? `Same structure, names and values can differ (${copies.length} of ${copyCount}, more with --top)`
    : "Same structure, names and values can differ"
}

/** CLI command: pix similar <place> [--top N] [--ignore-path P] [--only-path P] [--json] */
export const similarCommand = Command.make(
  "similar",
  {
    place: Argument.String("place").pipe(
      Argument.withMetavar("FILE[:LINE[-LINE]]"),
      Argument.withDescription(
        "Lines of an indexed file. One line stands for the function or class around it, and a file without lines for all of it. A PDF has no lines",
      ),
      Argument.filterMap(
        (text) => Option.fromNullOr(parsePlace(text)),
        (text) =>
          `Expected FILE, FILE:LINE, or FILE:START-END, for example src/a.ts:10-20. Received: ${text}`,
      ),
    ),
    top: Flag.Int("top").pipe(
      Flag.withSchema(PositiveIntSchema),
      Flag.withAlias("n"),
      Flag.withMetavar("COUNT"),
      Flag.withDescription("Maximum number of places in each of the two lists (default: 5)"),
      Flag.withDefault(5),
    ),
    ignorePaths: Flag.String("ignore-path").pipe(
      Flag.withMetavar("PATTERN"),
      Flag.withDescription("Leave out files that match a gitignore-style pattern; may be repeated"),
      Flag.atLeast(0),
    ),
    onlyPaths: Flag.String("only-path").pipe(
      Flag.withAlias("include"),
      Flag.withMetavar("PATTERN"),
      Flag.withDescription(
        "Find only places in files that match a gitignore-style pattern such as src/; may be repeated",
      ),
      Flag.atLeast(0),
    ),
  },
  ({ place, ...options }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const result = yield* d.spinner("Searching...", (yield* FindSimilar).find(place, options))
      yield* d.json(result)
      const { place: found } = result
      yield* d.log(`Similar to ${isPdf(found.file) ? found.file : formatLocation(found)}`, "info")
      yield* d.log(describeCopies(result), "info")
      if (result.copies.length > 0) yield* d.text(result.copies.map(formatCopy).join("\n"))
      yield* d.log(
        result.related.length > 0 ? "Similar meaning" : "Similar meaning: no place found",
        "info",
      )
      if (result.related.length > 0) yield* d.text(result.related.map(formatRelated).join("\n"))
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Find places similar to a piece of code: copies with the same structure, and places with a similar meaning. Refreshes the index first",
  ),
  Command.withShortDescription("Find copies of a place and related code"),
  Command.withExamples([
    {
      command: "pix similar src/parser.ts:40-72",
      description: "Find copies of these lines before you change them",
    },
    {
      command: "pix similar src/parser.ts:40",
      description: "The same for the function that contains line 40",
    },
    {
      command: 'pix similar src/parser.ts --ignore-path "*.test.*" --top 10',
      description: "Compare a whole file and leave out tests",
    },
  ]),
)
