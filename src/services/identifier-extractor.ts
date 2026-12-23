import { Effect, Layer, Option } from "effect"

import { IdentifierExtractor } from "../domain/ports.js"
import { getExtension } from "../lib/config/extension.js"
import { enclosingDeclarations } from "../lib/parsing/enclosing-declaration.js"
import { extractIdentifiers } from "../lib/parsing/identifier-extractor.js"
import { extractImports, packageModule } from "../lib/parsing/imports.js"
import { parseTreeSitterSource } from "../lib/parsing/tree-sitter.js"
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
  extractModule: (file, text) => {
    if (/(?:^|\/)package\.json$/u.test(file)) return Effect.succeed(packageModule(text))
    const extension = getExtension(file)
    const { parser } = registry[extension] ?? {}
    if (!parser) return Effect.succeed({ imports: [] })
    return Effect.try(() => ({ imports: extractImports(parser, extension, text) })).pipe(
      Effect.orElseSucceed(() => ({ imports: [] })),
    )
  },
  enclosingDeclarations: (file, text, ranges) => {
    const { parser, mapKind } = registry[getExtension(file)] ?? {}
    const none = ranges.map(() => Option.none())
    if (!parser || !mapKind) return Effect.succeed(none)
    return Effect.try(() =>
      enclosingDeclarations(parseTreeSitterSource(parser, text).rootNode, mapKind, text, ranges),
    ).pipe(Effect.orElseSucceed(() => none))
  },
})
