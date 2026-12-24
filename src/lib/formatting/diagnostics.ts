import type { IndexDiagnostic, MissingParser } from "../../domain/diagnostics.js"

const MAX_LISTED = 20

/** Shown before the first use, because npm hides what a package prints during its installation. */
export const NO_PARSERS =
  "No language parsers are installed, so pix splits all code along lines and finds no identifiers. Before the first search, choose your languages with pix parser, or install them by name, for example pix parser add typescript python."

/** Tell the user how to install the parsers that indexed files need, or `null` without any. */
export const formatMissingParsers = (missing: readonly MissingParser[]): string | null =>
  missing.length === 0
    ? null
    : `Files split along lines, because their parser is not installed or does not load: ${missing
        .map(({ parser, files }) => `${files} ${parser}`)
        .join(", ")}. Run pix parser add ${missing.map(({ parser }) => parser).join(" ")}`

const isPlainText = ({ kind, message }: IndexDiagnostic) =>
  kind === "parser-fallback" && message.startsWith("No AST parser")

/**
 * Summary of index diagnostics for humans. Files without a parser are normal, so they are only
 * counted. `formatMissingParsers` reports those whose parser can be installed.
 */
export const formatDiagnostics = (diagnostics: readonly IndexDiagnostic[]) => {
  const listed = diagnostics.filter(({ parser }) => parser === undefined)
  const details = listed.filter((diagnostic) => !isPlainText(diagnostic))
  const lines = details
    .slice(0, MAX_LISTED)
    .map(({ kind, file, message }) => `${kind}: ${file}: ${message}`)
  if (details.length > MAX_LISTED) {
    lines.push(`and ${details.length - MAX_LISTED} more, see pix status --json`)
  }
  return {
    withoutParser: listed.length - details.length,
    title: `Index diagnostics (${details.length})`,
    lines,
  }
}
