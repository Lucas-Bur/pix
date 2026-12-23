import { expect, it } from "@effect/vitest"
import { Console, Effect, Runtime } from "effect"
import { Argument, CliError, Command } from "effect/cli"
import * as Stdio from "effect/Stdio"

import { runCommand } from "../tests/test-utils/command.js"
import { memoryFsLayer } from "../tests/test-utils/memfs.js"
import { CliPresenterLive, reportDefect, reportUnhandled } from "./cli-errors.js"
import { StoreError } from "./domain/errors.js"

const probe = Command.make(
  "pix",
  {},
  () => new CliError.ShowHelp({ commandPath: ["pix"], errors: [] }),
).pipe(
  Command.withSubcommands([
    Command.make("find", { name: Argument.String("name") }, () => Effect.void),
    Command.make("fail", {}, () => new StoreError({ message: "disk unplugged" })),
    Command.make("crash", {}, () => Effect.die(new TypeError("words is not iterable"))),
    Command.make("crash-with-text", {}, () => Effect.die("no tag fits on a string")),
  ]),
)

/** Run the arguments as the real entry point does, and collect both output streams. */
const run = (args: readonly string[]) =>
  Effect.gen(function* () {
    const stdout: string[] = []
    const stderr: string[] = []
    const testConsole: Console.Console = Object.assign(Object.create(console), {
      log: (text: string) => stdout.push(text),
      error: (text: string) => stderr.push(text),
    })
    const error = yield* runCommand(probe)([...args]).pipe(
      Effect.catch(reportUnhandled),
      Effect.catchDefect(reportDefect),
      Effect.catchDefect(Effect.fail),
      Effect.flip,
      Effect.provide(CliPresenterLive),
      Effect.provide(memoryFsLayer({})),
      Effect.provide(Stdio.layerTest({ args: Effect.succeed(args) })),
      Effect.provideService(Console.Console, testConsole),
    )
    return { stdout: stdout.join("\n"), stderr: stderr.join("\n"), error }
  })

it.effect("wrong arguments print only a JSON error on stdout with --json", () =>
  Effect.gen(function* () {
    const missing = yield* run(["find", "--json"])
    expect(JSON.parse(missing.stdout)).toEqual({
      error: true,
      code: "INVALID_ARGUMENTS",
      message: "Missing required argument: name",
    })
    expect(missing.stderr).toBe("")
    expect(JSON.parse((yield* run(["-j"])).stdout)).toMatchObject({ code: "INVALID_ARGUMENTS" })
  }),
)

it.effect("wrong arguments print the command help without --json", () =>
  Effect.gen(function* () {
    const { stdout, stderr } = yield* run(["find"])
    expect(stdout).toContain("USAGE")
    expect(stderr).toContain("Missing required argument: name")
  }),
)

it.effect("a failure that no command reported appears once and without a stack trace", () =>
  Effect.gen(function* () {
    const human = yield* run(["fail"])
    expect(human).toMatchObject({ stdout: "", stderr: "STORE_ERROR: disk unplugged" })
    expect(human.error).toMatchObject({ [Runtime.errorReported]: false })
    const json = yield* run(["fail", "--json"])
    expect(JSON.parse(json.stdout)).toEqual({
      error: true,
      code: "STORE_ERROR",
      message: "disk unplugged",
    })
  }),
)

it.effect("a crash keeps stdout free of everything but JSON and shows its origin on stderr", () =>
  Effect.gen(function* () {
    const json = yield* run(["crash", "--json"])
    expect(JSON.parse(json.stdout)).toEqual({
      error: true,
      code: "UNKNOWN",
      message: "words is not iterable",
    })
    expect(json.stderr).toBe("TypeError: words is not iterable")
    expect(json.error).toMatchObject({ [Runtime.errorReported]: false })
    expect(yield* run(["crash"])).toMatchObject({ stdout: "", stderr: json.stderr })
    expect((yield* run(["crash-with-text"])).error).toMatchObject({
      [Runtime.errorReported]: false,
    })
  }),
)
