import { cp, mkdir } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"

import { parserPackage, ParserNameSchema, type ParserName } from "../../src/domain/parsers.js"
import {
  bindingFile,
  currentSystem,
  installationDirectory,
} from "../../src/lib/parsing/load-parser.js"

const require = createRequire(import.meta.url)
const REPOSITORY = resolve(import.meta.dirname, "../..")

/** Directory of the dev dependency that contains a parser. */
export const parserPackageDirectory = (name: ParserName): string => {
  const { packageName } = parserPackage(name, currentSystem())
  if (name !== "pdf") return join(REPOSITORY, "node_modules", packageName)
  // Only the main package can resolve the one for this system.
  const main = require.resolve("@llamaindex/liteparse/package.json")
  return dirname(createRequire(main).resolve(`${packageName}/package.json`))
}

/** Install all parsers from the dev dependencies, so that tests need no network. */
export default async () => {
  process.env.PIX_PARSER_DIR = join(REPOSITORY, "node_modules/.cache/pix-parsers")
  for (const name of ParserNameSchema.literals) {
    const source = parserPackageDirectory(name)
    // The PDF parser has a second library next to its module.
    const files = name === "pdf" ? "." : bindingFile(name)
    const target = join(installationDirectory(name), files)
    await mkdir(dirname(target), { recursive: true })
    await cp(join(source, files), target, { recursive: true })
  }
}
