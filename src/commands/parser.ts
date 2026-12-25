import { Effect } from "effect"
import { Argument, Command } from "effect/cli"

import { JsonOutput } from "../cli-output.js"
import { ParserError } from "../domain/errors.js"
import { ParserNameSchema, PARSERS, type ParserName } from "../domain/parsers.js"
import { Display, ParserStore } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

const NAMES = ParserNameSchema.literals

const namesArgument = (description: string) =>
  Argument.Literals("parser", NAMES).pipe(
    Argument.withDescription(`${description}: ${NAMES.join(", ")}`),
    Argument.atLeast(1),
  )

/** Install and remove parsers and report what changed. */
const changeParsers = (add: readonly ParserName[], remove: readonly ParserName[]) =>
  Effect.gen(function* () {
    const d = yield* Display
    const store = yield* ParserStore
    const added: ParserName[] = []
    const removed: ParserName[] = []
    /** Name what was already changed when a later parser fails. */
    const withProgress = ({ message, cause }: ParserError) => {
      const done = [
        ...(added.length > 0 ? [`Installed before that: ${added.join(", ")}`] : []),
        ...(removed.length > 0 ? [`Removed before that: ${removed.join(", ")}`] : []),
      ]
      return new ParserError({ message: [message, ...done].join("\n"), cause })
    }
    for (const name of new Set(add)) {
      const isNew = yield* d.spinner(
        `Installing the parser for ${PARSERS[name].label}...`,
        store.install(name).pipe(Effect.mapError(withProgress)),
      )
      if (isNew) added.push(name)
    }
    for (const name of new Set(remove)) {
      if (yield* store.remove(name).pipe(Effect.mapError(withProgress))) removed.push(name)
    }
    const installed = [...(yield* store.installed)]
    yield* d.json({ added, removed, installed })
    if (added.length > 0)
      yield* d.log(
        `Installed: ${added.join(", ")}. The next pix index or pix query reads the files for them again.`,
        "success",
      )
    if (removed.length > 0) yield* d.log(`Removed: ${removed.join(", ")}`, "success")
    if (added.length + removed.length === 0) yield* d.log("Nothing to change.", "info")
  })

const listParsers = Effect.gen(function* () {
  const d = yield* Display
  const installed = yield* (yield* ParserStore).installed
  const parsers = NAMES.map((name) => ({
    name,
    label: PARSERS[name].label,
    megabytes: PARSERS[name].megabytes,
    installed: installed.has(name),
  }))
  yield* d.json({ parsers })
  yield* d.table(
    ["Name", "Files", "Size", "Installed"],
    parsers.map((parser) => [
      parser.name,
      parser.label,
      `${parser.megabytes} MB`,
      parser.installed ? "yes" : "no",
    ]),
  )
})

/** Menu with the installed parsers checked. Unchecking one removes it. */
export const selectParsers = Effect.gen(function* () {
  const installed = yield* (yield* ParserStore).installed
  const selected = new Set(
    yield* (yield* Display).multiSelect(
      "Parsers to have installed",
      NAMES.map((name) => ({
        value: name,
        label: `${PARSERS[name].label} · ${PARSERS[name].megabytes} MB`,
      })),
      [...installed],
    ),
  )
  yield* changeParsers(
    NAMES.filter((name) => selected.has(name) && !installed.has(name)),
    NAMES.filter((name) => !selected.has(name) && installed.has(name)),
  )
})

/** CLI command: pix parser list */
export const parserListCommand = Command.make("list", {}, () => listParsers).pipe(
  Command.withDescription("List all parsers and whether they are installed"),
)

/** CLI command: pix parser add <parser...> */
export const parserAddCommand = Command.make(
  "add",
  { names: namesArgument("Parsers to install") },
  ({ names }) => changeParsers(names, []).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription("Download parsers and install them for all projects of this user"),
  Command.withExamples([
    { command: "pix parser add typescript python", description: "Install two parsers" },
  ]),
)

/** CLI command: pix parser remove <parser...> */
export const parserRemoveCommand = Command.make(
  "remove",
  { names: namesArgument("Parsers to remove") },
  ({ names }) => changeParsers([], names).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Delete installed parsers. Files that are already indexed stay as they are until they change",
  ),
  Command.withExamples([{ command: "pix parser remove kotlin", description: "Delete one parser" }]),
)

/**
 * Build the parser namespace. The caller supplies the leaves, because cli.ts gives each of them its
 * own layer.
 */
export const makeParserCommand = <const Subcommands extends readonly any[]>(
  subcommands: Subcommands,
) =>
  Command.make("parser", {}, () =>
    Effect.gen(function* () {
      const json = yield* JsonOutput
      return yield* json || !process.stdin.isTTY ? listParsers : selectParsers
    }).pipe(Effect.catch(reportError)),
  ).pipe(
    Command.withSubcommands(subcommands),
    Command.withDescription(
      "Choose the languages that pix splits along functions and classes, and whether it searches PDF documents. Opens a menu in a terminal",
    ),
    Command.withShortDescription("Choose and install parsers for languages and PDFs"),
    Command.withExamples([
      { command: "pix parser", description: "Choose parsers in a menu" },
      { command: "pix parser add python", description: "Install a parser without a menu" },
      { command: "pix parser add pdf", description: "Search the text of PDF documents" },
    ]),
  )
