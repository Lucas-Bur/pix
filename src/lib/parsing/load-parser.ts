import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import Parser from "tree-sitter"

import { PARSERS, type ParserName } from "../../domain/parsers.js"
import { parserDirectory } from "../model-directory.js"

/** Grammar of a file type. The TypeScript parser has a second one for files with JSX. */
export type Grammar = ParserName | "tsx"

type Language = NonNullable<Parameters<Parser["setLanguage"]>[0]>

/** Native module of a parser. Only the one for TypeScript contains several grammars. */
type Binding = Language & { readonly typescript?: Language; readonly tsx?: Language }

const require = createRequire(import.meta.url)
const loaded = new Map<Grammar, Parser>()

/** Parser that contains a grammar. */
export const parserOf = (grammar: Grammar): ParserName =>
  grammar === "tsx" ? "typescript" : grammar

/** Directory of an installed parser. Its name has the version, so pix versions can differ. */
export const installationDirectory = (name: ParserName): string =>
  join(parserDirectory(), `${name}-${PARSERS[name].version}`)

/** Path of the native module for this system inside an installation or package. */
export const bindingFile = (name: ParserName): string =>
  join(
    "prebuilds",
    `${process.platform}-${process.arch}`,
    `${PARSERS[name].packageName.replace("/", "+")}.node`,
  )

/** Whether the user installed a parser. */
export const isParserInstalled = (name: ParserName): boolean =>
  existsSync(join(installationDirectory(name), bindingFile(name)))

/**
 * Load the parser for a grammar, or return `null` when it is not installed. A running MCP server
 * finds parsers that were installed after its start. Throws when the native module does not load.
 */
export const loadParser = (grammar: Grammar): Parser | null => {
  const name = parserOf(grammar)
  if (!isParserInstalled(name)) return null
  const known = loaded.get(grammar)
  if (known) return known
  const binding: Binding = require(join(installationDirectory(name), bindingFile(name)))
  const language = grammar === "tsx" ? binding.tsx : (binding.typescript ?? binding)
  const parser = new Parser()
  parser.setLanguage(language)
  loaded.set(grammar, parser)
  return parser
}
