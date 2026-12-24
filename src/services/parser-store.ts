import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"

import { Effect, Layer } from "effect"

import { ParserError } from "../domain/errors.js"
import { ParserNameSchema, PARSERS, type ParserName } from "../domain/parsers.js"
import { ParserStore } from "../domain/ports.js"
import { rootMessage } from "../lib/errors/error-format.js"
import { parserDirectory } from "../lib/model-directory.js"
import {
  bindingFile,
  currentSystem,
  installationDirectory,
  isParserInstalled,
  isParserUsable,
  requireParser,
} from "../lib/parsing/load-parser.js"
import { ensurePinnedFile, extractArchive, installDirectory } from "../lib/pinned-file.js"

/** Systems for which the grammar packages contain a native module. */
const SYSTEMS = ["darwin", "linux", "win32"].flatMap((os) => [`${os}-arm64`, `${os}-x64`])

/** Keep only the module for this system and the license, about a tenth of the package. */
const download = async (name: ParserName, signal: AbortSignal) => {
  const { packageName, version, hash } = PARSERS[name]
  const system = currentSystem()
  if (!SYSTEMS.includes(system)) throw new Error(`There is none for ${system}`)
  const file = `${packageName.split("/").at(-1)}-${version}.tgz`
  await mkdir(parserDirectory(), { recursive: true })
  await installDirectory(installationDirectory(name), async (directory) => {
    const archive = join(directory, file)
    const url = `https://registry.npmjs.org/${packageName}/-/${file}`
    await ensurePinnedFile(archive, url, hash, signal)
    const members = [bindingFile(name).replaceAll("\\", "/"), "LICENSE"]
    await extractArchive(
      archive,
      directory,
      ["--strip-components=1", ...members.map((member) => `package/${member}`)],
      signal,
    )
    await rm(archive)
  })
}

const install = async (name: ParserName, signal: AbortSignal) => {
  if (isParserUsable(name)) return false
  const directory = installationDirectory(name)
  // Anything left here is damaged and would keep the new files from their place.
  await rm(directory, { recursive: true, force: true })
  await download(name, signal)
  try {
    requireParser(name)
  } catch (cause) {
    await rm(directory, { recursive: true, force: true })
    throw new Error(`It does not run on this system: ${rootMessage(cause)}`, { cause })
  }
  return true
}

/** Delete all versions of a parser, also those of other pix versions. */
const remove = async (name: ParserName) => {
  const all = await readdir(parserDirectory()).catch(() => [])
  const entries = all.filter((entry) => entry.startsWith(`${name}-`))
  for (const entry of entries) {
    await rm(join(parserDirectory(), entry), { recursive: true, force: true })
  }
  // An interrupted installation leaves a directory with this ending.
  return entries.some((entry) => !entry.endsWith(".part"))
}

const asParserError = (message: string) => (cause: unknown) =>
  new ParserError({
    message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  })

/** Parsers in the user's cache directory, downloaded from the npm registry. */
export const ParserStoreLive = Layer.succeed(ParserStore, {
  installed: Effect.sync(() => new Set(ParserNameSchema.literals.filter(isParserInstalled))),
  usable: (names) => Effect.sync(() => new Set([...names].filter(isParserUsable))),
  install: (name) =>
    Effect.tryPromise({
      try: (signal) => install(name, signal),
      catch: asParserError(`Could not install the parser ${name}`),
    }),
  remove: (name) =>
    Effect.tryPromise({
      try: () => remove(name),
      // Windows locks the module while a process has it loaded.
      catch: asParserError(
        `Could not remove the parser ${name}. Stop running pix processes, such as MCP servers, and try again`,
      ),
    }),
})
