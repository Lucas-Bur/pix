import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import Parser from "tree-sitter"

import { parserOf, PARSERS, type Grammar, type ParserName } from "../../domain/parsers.js"
import { parserDirectory } from "../model-directory.js"

type Language = NonNullable<Parameters<Parser["setLanguage"]>[0]>

/** Native module of a parser. Only the one for TypeScript contains several grammars. */
type Binding = Language & { readonly typescript?: Language; readonly tsx?: Language }

const require = createRequire(import.meta.url)

/** Loaded parsers by the path of their module and their grammar. */
const loaded = new Map<string, Parser>()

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
  name === "pdf"
    ? `liteparse.${PARSERS.pdf.builds[currentSystem()]?.target}.node`
    : join("prebuilds", currentSystem(), `${PARSERS[name].packageName.replace("/", "+")}.node`)

/** Path of the installed native module of a parser. */
export const bindingPath = (name: ParserName): string =>
  join(installationDirectory(name), bindingFile(name))

const loadedKey = (grammar: Grammar): string => `${bindingPath(parserOf(grammar))} ${grammar}`

/** Whether the user installed a parser. */
export const isParserInstalled = (name: ParserName): boolean => existsSync(bindingPath(name))

/** Load the parser for a grammar. Throws when its native module is missing or does not load. */
export const requireParser = (grammar: Grammar): Parser => {
  const known = loaded.get(loadedKey(grammar))
  if (known) return known
  const binding: Binding = require(bindingPath(parserOf(grammar)))
  const language = grammar === "tsx" ? binding.tsx : (binding.typescript ?? binding)
  const parser = new Parser()
  parser.setLanguage(language)
  loaded.set(loadedKey(grammar), parser)
  return parser
}

/**
 * Load the parser for a grammar, or return `null` when it is not installed or does not load. A
 * loaded parser stays available when the user removes it, so that a running refresh treats all
 * steps of a file alike.
 */
export const loadParser = (grammar: Grammar): Parser | null => {
  if (!loaded.has(loadedKey(grammar)) && !isParserInstalled(parserOf(grammar))) return null
  try {
    return requireParser(grammar)
  } catch {
    return null
  }
}

/**
 * Whether a parser is installed at this moment and loads on this system. The PDF parser never loads
 * in this process, so its files have to be enough. `pix parser add` checked that it runs.
 */
export const isParserUsable = (name: ParserName): boolean =>
  isParserInstalled(name) && (name === "pdf" || loadParser(name) !== null)
