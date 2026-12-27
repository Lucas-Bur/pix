import type { QueryOutput, QueryResponse } from "../../domain/query.js"

type SearchResult = QueryResponse["results"][number]

/** Format byte count as human-readable string (e.g. "1.5 MB") */
export const formatBytes = (bytes: number): string => {
  if (bytes === 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(1)} ${units[i]}`
}

/** Format a result's file location as metadata string. A PDF has pages instead of lines. */
const formatResultMetadata = ({
  root,
  file,
  page,
  startLine,
  endLine,
  within,
  otherRanges = [],
}: SearchResult): string => {
  const location = page === undefined ? `:${startLine}-${endLine}` : ` page ${page}`
  const others = otherRanges
    .map((range) => range.page ?? `${range.startLine}-${range.endLine}`)
    .join(", ")
  const enclosing = within ? ` in ${within.name} (${within.startLine}-${within.endLine})` : ""
  return `${root === undefined ? "" : `${root}/`}${file}${location}${enclosing}${others && `, also ${others}`}`
}

const formatScores = ({ score, rerankScore }: SearchResult): string =>
  rerankScore === undefined
    ? `(similarity: ${score.toFixed(2)})`
    : `(rerank: ${rerankScore.toFixed(3)}, similarity: ${score.toFixed(2)})`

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
    ...(result.page !== undefined && { page: result.page }),
    startLine: result.startLine,
    endLine: result.endLine,
    ...(result.within && { within: result.within }),
    ...(result.otherRanges && { otherRanges: result.otherRanges }),
    ...(result.text !== null && { text: result.text }),
    ...(result.contextBefore && { contextBefore: result.contextBefore }),
    ...(result.contextAfter && { contextAfter: result.contextAfter }),
  })),
  ...(response.validationErrors.length > 0 && { validationErrors: response.validationErrors }),
  ...(response.warnings.length > 0 && { warnings: response.warnings }),
})

const TRUNCATION_MARK = " [...]"

/**
 * Start of a text. Half of a surrogate pair, such as an emoji, is not valid in JSON for every
 * client.
 */
export const startOfText = (text: string, maxChars: number): string =>
  text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, "")

/** Leave out the context lines and, if that is not enough, the end of the text. */
const shortenResult = (result: SearchResult, maxChars: number): SearchResult | undefined => {
  const withoutContext = { ...result, contextBefore: null, contextAfter: null }
  if (result.text === null || result.text.length <= maxChars) return withoutContext
  const textBudget = maxChars - TRUNCATION_MARK.length
  if (textBudget <= 0) return undefined
  return { ...withoutContext, text: `${startOfText(result.text, textBudget)}${TRUNCATION_MARK}` }
}

/**
 * Apply a character budget to search results. Returns results in rank order capped by the budget.
 * The last result may lose its context lines and the end of its text to fit the remaining budget.
 * Character count includes file path, line numbers, chunk text, and context lines.
 */
export const applyCharBudget = (
  results: readonly SearchResult[],
  maxChars?: number,
): { results: readonly SearchResult[]; truncated: boolean } => {
  if (!maxChars || maxChars <= 0) return { results, truncated: false }

  let remaining = maxChars
  for (const [index, result] of results.entries()) {
    const metadata = `${formatResultMetadata(result)}\n`
    const context = [result.contextBefore, result.contextAfter].filter(Boolean)
    const chars = [`${metadata}${result.text ?? ""}`, ...context].join("\n").length
    if (chars > remaining) {
      const last =
        remaining < metadata.length ? undefined : shortenResult(result, remaining - metadata.length)
      return { results: [...results.slice(0, index), ...(last ? [last] : [])], truncated: true }
    }
    remaining -= chars
  }
  return { results, truncated: false }
}
