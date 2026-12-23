import { Console, Effect, Layer, Runtime } from "effect"
import { CliOutput } from "effect/cli"
import * as Stdio from "effect/Stdio"

import { errorText, formatError, markReported } from "./lib/errors/error-format.js"

/**
 * Whether the arguments ask for JSON. Commands read the parsed `JsonOutput` setting instead. This
 * is only for failures before or outside of a command, where no parsed value exists.
 */
const wantsJson = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const end = args.indexOf("--")
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === "--json" || arg === "-j")
})

const invalidArguments = (message: string) =>
  Console.log(JSON.stringify({ error: true, code: "INVALID_ARGUMENTS", message }))

/** Presents wrong arguments as a JSON error for `--json`, and with the command help otherwise. */
export const CliPresenterLive = Layer.effect(
  CliOutput.Presenter,
  Effect.gen(function* () {
    if (!(yield* wantsJson)) return CliOutput.defaultPresenter
    return {
      present: (event) => {
        if (event._tag === "InvalidInvocation") {
          return invalidArguments(event.errors.map(({ message }) => message).join("\n"))
        }
        if (event._tag === "Help" && event.reason === "Implicit") {
          const command = event.commandPath.join(" ")
          return invalidArguments(`${command} needs a subcommand, see ${command} --help`)
        }
        return CliOutput.defaultPresenter.present(event)
      },
    }
  }),
)

const isReported = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  Runtime.errorReported in error &&
  error[Runtime.errorReported] === false

/**
 * Print a failure that no command reported, for example while its services start. Without this, the
 * main runner would log it with a stack trace.
 */
export const reportUnhandled = <E>(error: E) =>
  Effect.gen(function* () {
    if (isReported(error)) return yield* Effect.fail(error)
    const formatted = formatError(error)
    yield* (yield* wantsJson)
      ? Console.log(JSON.stringify(formatted))
      : Console.error(`${formatted.code}: ${errorText(formatted)}`)
    return yield* Effect.fail(markReported(error))
  })

/**
 * Print a crash, which is a bug in pix. The main runner would log it to stdout, where `--json`
 * callers expect only JSON. The stack trace goes to stderr for a bug report.
 */
export const reportDefect = (defect: unknown) =>
  Effect.gen(function* () {
    if (yield* wantsJson) yield* Console.log(JSON.stringify(formatError(defect)))
    yield* Console.error(defect)
    // A new error, because the mark cannot be set on a string or a frozen object.
    return yield* Effect.die(markReported(new Error("Crash", { cause: defect })))
  })
