import { activePathWeights, type Config } from "../../domain/config.js"
import { pathMatcher } from "../path-filter.js"
import { tokenize } from "./tokenize.js"

const TEST_WORDS: ReadonlySet<string> = new Set(
  `test tests tested testing spec specs mock mocks mocked fixture fixtures assert asserts assertion
  assertions getestet testet testen testfall testfälle`.split(/\s+/u),
)

/** Path weights for one query. A query about tests does not lower them. */
export const pathWeightsFor = (
  query: string,
  config: Pick<Config, "testFiles" | "pathWeights">,
): Config["pathWeights"] =>
  tokenize(query).some((word) => TEST_WORDS.has(word))
    ? config.pathWeights
    : activePathWeights(config)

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
