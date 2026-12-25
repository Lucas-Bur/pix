import { Effect, Layer, Option } from "effect"

import { IdentifierExtractor } from "../domain/ports.js"
import { getExtension } from "../lib/config/extension.js"
import { readComponent } from "../lib/parsing/component.js"
import { enclosingDeclarations } from "../lib/parsing/enclosing-declaration.js"
import { extractIdentifiers } from "../lib/parsing/identifier-extractor.js"
import { extractImports, packageModule } from "../lib/parsing/imports.js"
import { loadParser } from "../lib/parsing/load-parser.js"
import { parseTreeSitterSource } from "../lib/parsing/tree-sitter.js"
import { buildExtensionRegistry } from "../lib/registry.js"

const registry = buildExtensionRegistry([])

/**
 * Parser and code of a file, or `null` when it has no parser or that is not installed. The code has
 * the same offsets as the text.
 */
const readCode = (file: string, text: string) => {
  const entry = registry[getExtension(file)]
  const parser = entry?.grammar ? loadParser(entry.grammar) : null
  if (!entry?.mapKind || !parser) return null
  const code = entry.isComponent ? readComponent(text).script : text
  return { parser, code, mapKind: entry.mapKind }
}

/**
 * Live layer for IdentifierExtractor. The extension registry supplies the grammar and the
 * declaration nodes of each language.
 */
export const IdentifierExtractorLive = Layer.succeed(IdentifierExtractor, {
  extractIdentifiers: (file, text, chunks) =>
    // The chunker parses the same text and reports a parser that fails or is missing.
    Effect.try(() => {
      const source = readCode(file, text)
      return source ? extractIdentifiers(source.parser, source.mapKind, source.code, chunks) : []
    }).pipe(Effect.orElseSucceed(() => [])),
  extractModule: (file, text) => {
    if (/(?:^|\/)package\.json$/u.test(file)) return Effect.succeed(packageModule(text))
    return Effect.try(() => {
      const source = readCode(file, text)
      return {
        imports: source ? extractImports(source.parser, getExtension(file), source.code) : [],
      }
    }).pipe(Effect.orElseSucceed(() => ({ imports: [] })))
  },
  enclosingDeclarations: (file, text, ranges, orEqual) => {
    const none = ranges.map(() => Option.none())
    return Effect.try(() => {
      const source = readCode(file, text)
      if (!source) return none
      const { rootNode } = parseTreeSitterSource(source.parser, source.code)
      return enclosingDeclarations(rootNode, source.mapKind, source.code, ranges, orEqual)
    }).pipe(Effect.orElseSucceed(() => none))
  },
})
