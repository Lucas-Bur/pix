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

/** Operating system and processor as in the names of native modules. */
export const currentSystem = (): string => `${process.platform}-${process.arch}`

/**
 * Directory of an installed parser. The version and the system are part of its name, because pix
 * versions differ and one home directory can serve several systems.
 */
export const installationDirectory = (name: ParserName): string =>
  join(parserDirectory(), `${name}-${PARSERS[name].version}-${currentSystem()}`)

/** Path of the native module for this system inside an installation or package. */
export const bindingFile = (name: ParserName): string =>
  join("prebuilds", currentSystem(), `${PARSERS[name].packageName.replace("/", "+")}.node`)

/** Whether the user installed a parser. */
export const isParserInstalled = (name: ParserName): boolean =>
  existsSync(join(installationDirectory(name), bindingFile(name)))

/** Load the parser for a grammar. Throws when its native module is missing or does not load. */
export const requireParser = (grammar: Grammar): Parser => {
  const known = loaded.get(grammar)
  if (known) return known
  const name = parserOf(grammar)
  const binding: Binding = require(join(installationDirectory(name), bindingFile(name)))
  const language = grammar === "tsx" ? binding.tsx : (binding.typescript ?? binding)
  const parser = new Parser()
  parser.setLanguage(language)
  loaded.set(grammar, parser)
  return parser
}

/**
 * Load the parser for a grammar, or return `null` when it is not installed or does not load. A
 * running MCP server notices parsers that were installed or removed after its start.
 */
export const loadParser = (grammar: Grammar): Parser | null => {
  if (!isParserInstalled(parserOf(grammar))) return null
  try {
    return requireParser(grammar)
  } catch {
    return null
  }
}
