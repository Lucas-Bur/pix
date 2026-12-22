import type { QueryOutput, QueryResponse } from "../../domain/query.js"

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

/** Format a search result for display. A result without source text is one line. */
export const formatResult = (result: SearchResult): string => {
  const header = `#${result.rank}  ${formatResultMetadata(result)} ${formatScores(result)}`
  if (result.text === null) return header
  const contextBefore = result.contextBefore ? `\n${result.contextBefore}` : ""
  const contextAfter = result.contextAfter ? `\n${result.contextAfter}` : ""
  return `${header}${contextBefore}\n${result.text}${contextAfter}`
}

/**
 * Select what callers see. Everything without a value is left out, because each field costs an
 * agent tokens, and so are the raw scores that only `mergeProjects` needs.
 */
export const toQueryOutput = (response: QueryResponse): QueryOutput => ({
  ...(response.root !== undefined && { root: response.root }),
  ...(response.excludedRepositories && { excludedRepositories: response.excludedRepositories }),
  indexRefresh: response.indexRefresh,
  results: response.results.map((result) => ({
    rank: result.rank,
    score: result.score,
    ...(result.rerankScore !== undefined && { rerankScore: result.rerankScore }),
    ...(result.root !== undefined && { root: result.root }),
    file: result.file,
    startLine: result.startLine,
    endLine: result.endLine,
    ...(result.otherRanges && { otherRanges: result.otherRanges }),
    ...(result.text !== null && { text: result.text }),
    ...(result.contextBefore && { contextBefore: result.contextBefore }),
    ...(result.contextAfter && { contextAfter: result.contextAfter }),
  })),
  ...(response.validationErrors.length > 0 && { validationErrors: response.validationErrors }),
  ...(response.warnings.length > 0 && { warnings: response.warnings }),
})

/**
 * Apply a character budget to search results. Returns results in rank order capped by the budget.
 * The last result may be truncated to fit the remaining budget. Character count includes file path,
 * line numbers, chunk text, and context lines.
 */
export const applyCharBudget = (
  results: readonly SearchResult[],
  maxChars?: number,
): { results: readonly SearchResult[]; truncated: boolean } => {
  if (!maxChars || maxChars <= 0) return { results, truncated: false }

  const budgeted: SearchResult[] = []
  let remaining = maxChars
  let truncated = false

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
      truncated = true
      const textBudget = remaining - metadata.length - indicator.length
      if (textBudget <= 0) break
      budgeted.push({
        ...result,
        text: `${text.slice(0, textBudget)}${indicator}`,
        contextBefore: null,
        contextAfter: null,
      })
      break
    }
  }

  return { results: budgeted, truncated }
}
