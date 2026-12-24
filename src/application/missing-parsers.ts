import { Effect } from "effect"

import {
  countNeededParsers,
  type IndexDiagnostic,
  type MissingParser,
} from "../domain/diagnostics.js"
import { ParserStore } from "../domain/ports.js"

/**
 * Parsers that indexed files still need. Diagnostics stay in the index until the next refresh, so a
 * parser that was installed in the meantime does not count.
 */
export const findMissingParsers = (
  diagnostics: readonly IndexDiagnostic[],
): Effect.Effect<readonly MissingParser[], never, ParserStore> =>
  Effect.gen(function* () {
    const needed = countNeededParsers(diagnostics)
    const usable = yield* (yield* ParserStore).usable(needed.map(({ parser }) => parser))
    return needed.filter(({ parser }) => !usable.has(parser))
  })
