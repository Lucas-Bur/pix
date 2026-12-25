import type { LineRange, ProjectSearchResult } from "../../domain/query.js"

/** Further matches listed per file. In a small project every chunk ranks, relevant or not. */
const MAX_OTHER_RANGES = 3

/**
 * Keep the best chunk of each file and attach the line ranges of its next matches. Stops at the
 * first file beyond `topK`, so only chunks ranked above it are listed. Several chunks of one long
 * line have the same line range, which is listed once, like a page of a PDF.
 */
export const groupByFile = <T extends Pick<ProjectSearchResult, "file" | "page"> & LineRange>(
  ranked: readonly T[],
  topK: number,
): (T & Pick<ProjectSearchResult, "otherRanges">)[] => {
  type OtherRange = NonNullable<ProjectSearchResult["otherRanges"]>[number]
  const files = new Map<string, { readonly best: T; readonly otherRanges: OtherRange[] }>()
  for (const result of ranked) {
    const { startLine, endLine, page } = result
    const known = files.get(result.file)
    if (!known) {
      if (files.size >= topK) break
      files.set(result.file, { best: result, otherRanges: [] })
    } else if (
      known.otherRanges.length < MAX_OTHER_RANGES &&
      ![known.best, ...known.otherRanges].some((range) =>
        page === undefined
          ? range.startLine === startLine && range.endLine === endLine
          : range.page === page,
      )
    ) {
      known.otherRanges.push({ ...(page !== undefined && { page }), startLine, endLine })
    }
  }
  return [...files.values()].map(({ best, otherRanges }) =>
    otherRanges.length > 0 ? { ...best, otherRanges } : best,
  )
}
