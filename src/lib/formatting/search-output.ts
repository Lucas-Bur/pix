import type { QueryResponse } from "../../domain/query.js"

type SearchResult = QueryResponse["results"][number]

/** Format byte count as human-readable string (e.g. "1.5 MB") */
export const formatBytes = (bytes: number): string => {
  if (bytes === 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(1)} ${units[i]}`
}

/** Format a result's file location as metadata string */
const formatResultMetadata = ({
  root,
  file,
  startLine,
  endLine,
  otherRanges = [],
}: SearchResult): string => {
  const others = otherRanges.map((range) => `${range.startLine}-${range.endLine}`).join(", ")
  return `${root === undefined ? "" : `${root}/`}${file}:${startLine}-${endLine}${others && `, also ${others}`}`
}

const formatScores = ({ score, rerankScore }: SearchResult): string =>
  rerankScore === undefined
    ? `(score: ${score.toFixed(3)})`
    : `(rerank: ${rerankScore.toFixed(3)}, score: ${score.toFixed(3)})`

/** Format a search result for display. Omits chunk text when `noContent` is true. */
export const formatResult = (result: SearchResult, noContent = false): string => {
  const header = `#${result.rank}  ${formatResultMetadata(result)} ${formatScores(result)}`
  if (noContent) return header
  const contextBefore = result.contextBefore ? `\n${result.contextBefore}` : ""
  const contextAfter = result.contextAfter ? `\n${result.contextAfter}` : ""
  return `${header}${contextBefore}\n${result.text ?? ""}${contextAfter}`
}

/** Build optional content fields for a single JSON output entry. */
const buildContentFields = (
  r: SearchResult,
  ctxLines: number,
  noContent: boolean,
): Record<string, unknown> => {
  if (noContent) return {}
  return {
    text: r.text ?? "",
    ...(ctxLines > 0 && r.contextBefore && { contextBefore: r.contextBefore }),
    ...(ctxLines > 0 && r.contextAfter && { contextAfter: r.contextAfter }),
  }
}

export const toJsonOutput = (
  results: readonly SearchResult[],
  ctxLines: number,
  noContent = false,
) =>
  results.map((r) => ({
    rank: r.rank,
    score: r.score,
    ...(r.rerankScore !== undefined && { rerankScore: r.rerankScore }),
    ...(r.root !== undefined && { root: r.root }),
    file: r.file,
    startLine: r.startLine,
    endLine: r.endLine,
    ...(r.otherRanges && { otherRanges: r.otherRanges }),
    ...buildContentFields(r, ctxLines, noContent),
  }))

/**
 * Apply a character budget to search results. Returns results in rank order capped by the budget.
 * The last result may be truncated to fit the remaining budget. Character count includes file path,
 * line numbers, chunk text, and context lines.
 */
export const applyCharBudget = (
  results: readonly SearchResult[],
  maxChars?: number,
): { results: readonly SearchResult[] } => {
  if (!maxChars || maxChars <= 0) return { results }

  const budgeted: SearchResult[] = []
  let remaining = maxChars

  for (const result of results) {
    const indicator = " [...]"
    const metadata = `${formatResultMetadata(result)}\n`
    const text = result.text ?? ""
    const formatted = `${metadata}${text}${result.contextBefore ? `\n${result.contextBefore}` : ""}${result.contextAfter ? `\n${result.contextAfter}` : ""}`
    const chars = formatted.length

    if (chars <= remaining) {
      budgeted.push(result)
      remaining -= chars
    } else {
      const textBudget = remaining - metadata.length - indicator.length
      if (textBudget <= 0) break
      const truncated = text.slice(0, textBudget)
      budgeted.push({
        ...result,
        text: `${truncated}${indicator}`,
        contextBefore: null,
        contextAfter: null,
      })
      break
    }
  }

  return { results: budgeted }
}
