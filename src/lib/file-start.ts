import { Effect } from "effect"

import type { Chunk } from "../domain/chunk.js"
import type { Embedder } from "../domain/ports.js"

/** Characters of the chunks that represent a file. About as much as one chunk. */
const FILE_START_CHARACTERS = 1_500

/** Text that stands for a whole file in the Dense model: its path and the start of its chunks. */
export const fileStartText = (file: string, chunks: readonly Pick<Chunk, "text">[]): string => {
  const start = chunks.map(({ text }) => text).join("\n")
  return `${file}\n${start.slice(0, FILE_START_CHARACTERS)}`
}

/**
 * Embed starts of files or chunks. Chunks always fit into the model, but the start of a file has a
 * fixed length, and Chinese text or encoded data can need more than one token per character.
 */
export const embedWithinLimit = (
  { limits, countTokens, batch }: Pick<typeof Embedder.Service, "limits" | "countTokens" | "batch">,
  texts: readonly string[],
) => {
  const shorten = (original: string) =>
    Effect.gen(function* () {
      let text = original
      while ((yield* countTokens(text)) > limits.maxInputTokens) {
        text = text.slice(0, Math.floor(text.length / 2))
      }
      return text
    })
  return Effect.flatMap(Effect.forEach(texts, shorten, { concurrency: 8 }), batch)
}
