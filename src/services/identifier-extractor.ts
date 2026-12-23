import { Effect, Layer } from "effect"

import { IdentifierExtractor } from "../domain/ports.js"
import { getExtension } from "../lib/config/extension.js"
import { extractIdentifiers } from "../lib/parsing/identifier-extractor.js"
import { buildExtensionRegistry } from "../lib/registry.js"

const registry = buildExtensionRegistry([])

/**
 * Live layer for IdentifierExtractor. The extension registry supplies the parser and the
 * declaration nodes of each language.
 */
export const IdentifierExtractorLive = Layer.succeed(IdentifierExtractor, {
  extractIdentifiers: (file, text, chunks) => {
    const { parser, mapKind } = registry[getExtension(file)] ?? {}
    if (!parser || !mapKind) return Effect.succeed([])
    // The chunker parses the same text and reports a parser that fails.
    return Effect.try(() => extractIdentifiers(parser, mapKind, text, chunks)).pipe(
      Effect.orElseSucceed(() => []),
    )
  },
})
