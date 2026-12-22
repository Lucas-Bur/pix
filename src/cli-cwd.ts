import { NodeServices } from "@effect/platform-node"
import { Context, Effect, Layer, Option } from "effect"
import { CliError, Flag, GlobalFlag } from "effect/cli"

import { ProjectRegistry } from "./domain/ports.js"
import { findProjects } from "./domain/project.js"
import { findProjectRoot } from "./services/worktree.js"

/** Global CLI setting naming the directory a command runs in. */
export const WorkingDirectory = GlobalFlag.Setting("cwd")({
  flag: Flag.Directory("cwd", { mustExist: true }).pipe(
    Flag.withAlias("C"),
    Flag.withMetavar("DIRECTORY"),
    Flag.withDescription(
      "Run as if pix was started in this directory (default: current directory)",
    ),
    Flag.optional,
  ),
})

/** Global CLI setting naming an indexed project a command runs in. */
export const ProjectName = GlobalFlag.Setting("project")({
  flag: Flag.String("project").pipe(
    Flag.withAlias("P"),
    Flag.withMetavar("NAME"),
    Flag.withDescription("Run in the indexed project with this name, see pix project list"),
    Flag.optional,
  ),
})

/** Directory the user selected, before pix looks for the project that contains it. */
class StartDirectory extends Context.Service<StartDirectory, string>()("StartDirectory") {}

// The command line runner prints a UserError as plain text. Others would appear with a stack trace.
const invalidProject = (value: string, expected: string) => {
  const cause = new CliError.InvalidValue({ option: "project", value, expected, kind: "flag" })
  return new CliError.UserError({ cause, userMessage: cause.message })
}

const selectDirectory = Effect.gen(function* () {
  const directory = yield* WorkingDirectory
  const name = yield* ProjectName
  if (Option.isNone(name)) return Option.getOrElse(directory, () => process.cwd())
  if (Option.isSome(directory)) {
    return yield* invalidProject(name.value, "either --project or --cwd, not both")
  }
  const projects = yield* (yield* ProjectRegistry).list
  const matches = findProjects(projects, name.value)
  if (matches.length === 1) return matches[0]!.root
  return yield* invalidProject(
    name.value,
    matches.length === 0
      ? "a name from pix project list"
      : `a unique name. Use --cwd with one of: ${matches.map(({ root }) => root).join(", ")}`,
  )
})

/**
 * Enters the project that contains the selected directory before any command layer is built. Every
 * adapter, native library and child process resolves project files against the process directory,
 * so changing it once keeps them all consistent.
 */
export const WorkingDirectoryLive = Layer.effect(
  StartDirectory,
  Effect.gen(function* () {
    const directory = yield* selectDirectory
    yield* Effect.sync(() => process.chdir(directory))
    // Read back, because the operating system resolves symbolic links and relative paths.
    const start = process.cwd()
    const root = yield* findProjectRoot(start).pipe(Effect.provide(NodeServices.layer))
    if (root !== start) yield* Effect.sync(() => process.chdir(root))
    return start
  }),
)

/** Return to the selected directory, for commands that create a project there. */
export const StayInStartDirectory = Layer.effectDiscard(
  Effect.gen(function* () {
    const start = yield* StartDirectory
    yield* Effect.sync(() => process.chdir(start))
  }),
)
