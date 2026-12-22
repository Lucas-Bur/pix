import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Context, Effect, Exit, Layer } from "effect"
import { Command } from "effect/cli"

import {
  ProjectName,
  StayInStartDirectory,
  WorkingDirectory,
  WorkingDirectoryLive,
} from "./cli-cwd.js"
import { ProjectRegistry } from "./domain/ports.js"
import { findProjects, type RegisteredProject } from "./domain/project.js"

class LayerDirectory extends Context.Service<LayerDirectory, string>()("LayerDirectory") {}

const layerDirectory = Layer.effect(
  LayerDirectory,
  Effect.sync(() => process.cwd()),
)

const probe = (seen: string[], projects: readonly RegisteredProject[] = []) => {
  const record = Effect.map(LayerDirectory, (directory) => {
    seen.push(directory)
  })
  const command = Command.make("pix", {}).pipe(
    Command.withSubcommands([
      Command.make("probe", {}, () => record).pipe(Command.provide(layerDirectory)),
      Command.make("create", {}, () => record).pipe(
        Command.provide(Layer.provide(layerDirectory, StayInStartDirectory)),
      ),
    ]),
    Command.provide(
      WorkingDirectoryLive.pipe(
        Layer.provide(
          Layer.mock(ProjectRegistry, {
            find: (name) => Effect.succeed(findProjects(projects, name)),
          }),
        ),
      ),
    ),
    Command.withGlobalFlags([WorkingDirectory, ProjectName]),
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

const project = (root: string, name: string, worktree = false): RegisteredProject => ({
  root,
  name,
  repository: null,
  worktree,
})

it.effect("-C and --cwd select the directory before command layers are built", () =>
  Effect.gen(function* () {
    const { directory } = yield* temporaryDirectory
    const other = join(directory, "other")
    mkdirSync(other)
    const seen: string[] = []
    for (const args of [
      ["-C", directory, "probe"],
      ["probe", "--cwd", directory],
    ]) {
      process.chdir(other)
      yield* probe(seen)(args)
    }
    process.chdir(other)
    yield* probe(seen)(["probe"])
    expect(seen).toEqual([directory, directory, other])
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

it.effect("commands run in the project that contains the directory, except for creating one", () =>
  Effect.gen(function* () {
    const { directory } = yield* temporaryDirectory
    const nested = join(directory, "src", "lib")
    mkdirSync(join(directory, ".git"))
    mkdirSync(join(directory, ".pix"))
    writeFileSync(join(directory, ".pix", "config.json"), "{}")
    mkdirSync(nested, { recursive: true })
    const seen: string[] = []
    yield* probe(seen)(["probe", "-C", nested])
    yield* probe(seen)(["create", "-C", nested])
    expect(seen).toEqual([directory, nested])
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)

it.effect("--project selects an indexed project and prefers the main checkout", () =>
  Effect.gen(function* () {
    const { directory } = yield* temporaryDirectory
    const [main, worktree] = [join(directory, "main"), join(directory, "worktree")]
    mkdirSync(main)
    mkdirSync(worktree)
    const seen: string[] = []
    const run = probe(seen, [
      project(main, "app"),
      project(worktree, "app", true),
      project(main, "twice"),
      project(worktree, "twice"),
    ])
    yield* run(["probe", "--project", "app"])
    expect(seen).toEqual([main])
    for (const args of [
      ["probe", "-P", "unknown"],
      ["probe", "-P", "twice"],
      ["probe", "-P", "app", "-C", worktree],
    ]) {
      expect(Exit.isFailure(yield* Effect.exit(run(args)))).toBe(true)
    }
    expect(seen).toEqual([main])
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)
