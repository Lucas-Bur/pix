import type { Config } from "../../domain/config.js"
import { pathMatcher } from "../path-filter.js"

/**
 * Multiply fused scores by the weight of their file and sort again. The last matching rule decides,
 * and a file without a match keeps its score. Every result stays in the list.
 */
export const applyPathWeights = <T extends { readonly file: string; readonly score: number }>(
  results: readonly T[],
  rules: Config["pathWeights"],
): (T & { readonly pathWeight: number })[] => {
  const matchers = rules.map(({ paths, weight }) => ({
    matches: pathMatcher(paths, { caseSensitive: true }),
    weight,
  }))
  return results
    .map((result) => {
      const pathWeight = matchers.findLast(({ matches }) => matches?.(result.file))?.weight ?? 1
      return { ...result, score: result.score * pathWeight, pathWeight }
    })
    .sort((left, right) => right.score - left.score)
}
