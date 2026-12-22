import type { IdentifierIndexMaps } from "../../domain/identifier-index.js"
import type { RankedChunk } from "../../domain/ports.js"
import { splitIdentifier } from "../parsing/split-identifier.js"
import { lookup } from "./lookup.js"

/**
 * Re-exported alias for the scorer's input shape. Defined in domain (Record-based for direct JSON
 * serialization), used by both rankIdentity and rankCamelCase.
 */
export type IdentifierIndex = IdentifierIndexMaps

const WORD = /[\p{L}\p{N}_$]+/gu

/**
 * Names that a text mentions: every word in backticks, and words that prose rarely contains, such
 * as `runQuery`, `HTTPException`, or `max_size`.
 */
const mentionedNames = (text: string): ReadonlySet<string> =>
  new Set(
    text.split("`").flatMap((part, index, parts) => {
      const isQuoted = index % 2 === 1 && index < parts.length - 1
      const words = part.match(WORD) ?? []
      return isQuoted
        ? words
        : words.filter((word) => word.includes("_") || splitIdentifier(word).length > 1)
    }),
  )

/** A name declared in more chunks, such as `__init__`, says little about what a question is after. */
const MAX_CHUNKS_PER_MENTION = 20

/**
 * Chunks that declare a name mentioned in a question. They also have to declare its word parts, so
 * "WebSocket" does not find a variable `websocket` unless other names of the chunk contain them.
 */
const chunksOfMention = (name: string, index: IdentifierIndex): readonly number[] => {
  const declaring = lookup(index.exact, name.toLowerCase()) ?? []
  if (declaring.length > MAX_CHUNKS_PER_MENTION) return []
  const parts = splitIdentifier(name).map((part) => new Set(lookup(index.split, part)))
  return declaring.filter((chunk) => parts.every((chunks) => chunks.has(chunk)))
}

/**
 * Chunks for each name that a query looks up: the complete query, or the identifiers that a longer
 * question mentions.
 */
const lookUpNames = (queryText: string, index: IdentifierIndex): readonly (readonly number[])[] => {
  const query = queryText.normalize("NFC")
  const complete = lookup(index.exact, query.toLowerCase())
  if (complete !== undefined) return [complete]
  return Array.from(mentionedNames(query), (name) => chunksOfMention(name, index))
}

/**
 * Score chunks by exact identifier-name match.
 *
 * A chunk gets one point for each queried name that it declares. Keys of the index are lowercase.
 */
export const rankIdentity = (queryText: string, index: IdentifierIndex): readonly RankedChunk[] => {
  const scores = new Map<number, number>()
  for (const chunks of lookUpNames(queryText, index)) {
    for (const chunkIndex of new Set(chunks)) {
      scores.set(chunkIndex, (scores.get(chunkIndex) ?? 0) + 1)
    }
  }
  return Array.from(scores, ([chunkIndex, score]) => ({ chunkIndex, score })).sort(
    (left, right) => right.score - left.score,
  )
}
