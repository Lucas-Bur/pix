import type { IndexDiagnostic } from "../../domain/diagnostics.js"

const MAX_LISTED = 20

const isPlainText = ({ kind, message }: IndexDiagnostic) =>
  kind === "parser-fallback" && message.startsWith("No AST parser")

/**
 * Summary of index diagnostics for humans. Files without a parser are normal, so they are only
 * counted.
 */
export const formatDiagnostics = (diagnostics: readonly IndexDiagnostic[]) => {
  const details = diagnostics.filter((diagnostic) => !isPlainText(diagnostic))
  const lines = details
    .slice(0, MAX_LISTED)
    .map(({ kind, file, message }) => `${kind}: ${file}: ${message}`)
  if (details.length > MAX_LISTED) {
    lines.push(`and ${details.length - MAX_LISTED} more, see pix status --json`)
  }
  return {
    withoutParser: diagnostics.length - details.length,
    title: `Index diagnostics (${details.length})`,
    lines,
  }
}
