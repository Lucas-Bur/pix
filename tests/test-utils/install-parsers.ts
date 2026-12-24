import { cp, mkdir } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { ParserNameSchema, PARSERS } from "../../src/domain/parsers.js"
import { bindingFile, installationDirectory } from "../../src/lib/parsing/load-parser.js"

const REPOSITORY = resolve(import.meta.dirname, "../..")

/** Install all parsers from the dev dependencies, so that tests need no network. */
export default async () => {
  process.env.PIX_PARSER_DIR = join(REPOSITORY, "node_modules/.cache/pix-parsers")
  for (const name of ParserNameSchema.literals) {
    const target = join(installationDirectory(name), bindingFile(name))
    await mkdir(dirname(target), { recursive: true })
    await cp(join(REPOSITORY, "node_modules", PARSERS[name].packageName, bindingFile(name)), target)
  }
}
