import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Context, Effect, Exit, Layer } from "effect"
import { Command } from "effect/cli"

import { WorkingDirectory, WorkingDirectoryLive } from "./cli-cwd.js"

class StartDirectory extends Context.Service<StartDirectory, string>()("StartDirectory") {}

const probe = (seen: string[]) => {
  const command = Command.make("pix", {}).pipe(
    Command.withSubcommands([
      Command.make("probe", {}, () =>
        Effect.map(StartDirectory, (directory) => {
          seen.push(directory)
        }),
      ).pipe(
        Command.provide(
          Layer.effect(
            StartDirectory,
            Effect.sync(() => process.cwd()),
          ),
        ),
      ),
    ]),
    Command.provide(WorkingDirectoryLive),
    Command.withGlobalFlags([WorkingDirectory]),
  )
  return Command.runWith(command, { version: "test" })
}

const temporaryDirectory = Effect.acquireRelease(
  Effect.sync(() => ({
    previous: process.cwd(),
    directory: realpathSync(mkdtempSync(join(tmpdir(), "pix-cwd-"))),
  })),
  ({ previous, directory }) =>
    Effect.sync(() => {
      process.chdir(previous)
      rmSync(directory, { recursive: true, force: true })
    }),
)

it.effect("-C and --cwd select the directory before command layers are built", () =>
  Effect.gen(function* () {
    const { previous, directory } = yield* temporaryDirectory
    const seen: string[] = []
    for (const args of [
      ["-C", directory, "probe"],
      ["probe", "--cwd", directory],
    ]) {
      yield* probe(seen)(args)
      yield* Effect.sync(() => process.chdir(previous))
    }
    yield* probe(seen)(["probe"])
    expect(seen).toEqual([directory, directory, previous])
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.effect("--cwd rejects a directory that does not exist", () =>
  Effect.gen(function* () {
    const seen: string[] = []
    const exit = yield* Effect.exit(probe(seen)(["probe", "--cwd", "/does/not/exist"]))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(seen).toEqual([])
  }).pipe(Effect.provide(NodeServices.layer)),
)
