import { Effect, Layer, Option } from "effect"

import { IdentifierExtractor } from "../domain/ports.js"
import { getExtension } from "../lib/config/extension.js"
import { enclosingDeclarations } from "../lib/parsing/enclosing-declaration.js"
import { extractIdentifiers } from "../lib/parsing/identifier-extractor.js"
import { extractImports, packageModule } from "../lib/parsing/imports.js"
import { loadParser } from "../lib/parsing/load-parser.js"
import { parseTreeSitterSource } from "../lib/parsing/tree-sitter.js"
import { buildExtensionRegistry } from "../lib/registry.js"

const registry = buildExtensionRegistry([])

/** Parser of a file, or `null` when there is none or it is not installed. */
const parserFor = (file: string) => {
  const grammar = registry[getExtension(file)]?.grammar
  return grammar ? loadParser(grammar) : null
}

/**
 * Live layer for IdentifierExtractor. The extension registry supplies the grammar and the
 * declaration nodes of each language.
 */
export const IdentifierExtractorLive = Layer.succeed(IdentifierExtractor, {
  extractIdentifiers: (file, text, chunks) =>
    // The chunker parses the same text and reports a parser that fails or is missing.
    Effect.try(() => {
      const parser = parserFor(file)
      const mapKind = registry[getExtension(file)]?.mapKind
      return parser && mapKind ? extractIdentifiers(parser, mapKind, text, chunks) : []
    }).pipe(Effect.orElseSucceed(() => [])),
  extractModule: (file, text) => {
    if (/(?:^|\/)package\.json$/u.test(file)) return Effect.succeed(packageModule(text))
    return Effect.try(() => {
      const parser = parserFor(file)
      return { imports: parser ? extractImports(parser, getExtension(file), text) : [] }
    }).pipe(Effect.orElseSucceed(() => ({ imports: [] })))
  },
  enclosingDeclarations: (file, text, ranges) => {
    const none = ranges.map(() => Option.none())
    return Effect.try(() => {
      const parser = parserFor(file)
      const mapKind = registry[getExtension(file)]?.mapKind
      if (!parser || !mapKind) return none
      const { rootNode } = parseTreeSitterSource(parser, text)
      return enclosingDeclarations(rootNode, mapKind, text, ranges)
    }).pipe(Effect.orElseSucceed(() => none))
  },
})
