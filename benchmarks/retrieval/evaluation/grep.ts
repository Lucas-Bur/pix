import type { Chunk } from "../../../src/domain/chunk.js"
import type { RankedChunk } from "../../../src/domain/ports.js"

/** English and German function words that nobody would search for. */
const STOP_WORDS = new Set(
  (
    "a about after all an and any are as at be been before between but by can could did do does " +
    "each every for from get gets had has have how if in into is it its may more most no not of on " +
    "one only or our over own should so some still that the their them then there these they this " +
    "those to too was we were what when where whether which while who whole why will with would you " +
    "ab aber alle als am an andere anderen anderer auch auf aus bei bevor beim bis da damit das dass " +
    "dem den der des die dies diese dieser doch durch ein eine einem einen einer eines er es " +
    "für hat haben ihr im in ist kann kein keine man mehr mit nach nicht noch nur ob oder " +
    "ohne sein sich sie sind so über um und uns unter vom von vor wann war warum was welche welchem " +
    "welcher welches wenn wer werden wie wieder wird wo wurde wurden zu zum zur zwischen"
  ).split(" "),
)

/** Distinct words of a question in lower case, without function words and very short words. */
export const grepTerms = (query: string): readonly string[] => [
  ...new Set(
    (query.toLowerCase().match(/[\p{L}\p{N}_]+(?:\.[\p{L}\p{N}_]+)*/gu) ?? []).filter(
      (word) => word.length >= 3 && !STOP_WORDS.has(word),
    ),
  ),
]

/**
 * Text search baseline: the lines that `grep -i -F` finds for any term of the question, counted per
 * chunk. Grep has no ranking, so chunks with more distinct terms come first, then chunks with more
 * matching lines, then the order of the files.
 */
export const rankGrep = (query: string, chunks: readonly Chunk[]): readonly RankedChunk[] => {
  const terms = grepTerms(query)
  return chunks
    .flatMap(({ text }, chunkIndex) => {
      const lowerText = text.toLowerCase()
      const found = terms.filter((term) => lowerText.includes(term))
      if (found.length === 0) return []
      const lines = lowerText
        .split("\n")
        .filter((line) => found.some((term) => line.includes(term))).length
      // The line count adds less than 1, so it only orders chunks with equally many terms.
      return [{ chunkIndex, score: found.length + lines / (lines + 1) }]
    })
    .sort((left, right) => right.score - left.score)
}
