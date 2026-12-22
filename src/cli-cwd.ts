import { Effect, Layer, Option } from "effect"
import { Flag, GlobalFlag } from "effect/cli"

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

/**
 * Enters the selected directory before any command layer is built. Every adapter, native library
 * and child process resolves project files against the process directory, so changing it once keeps
 * them all consistent.
 */
export const WorkingDirectoryLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const directory = yield* WorkingDirectory
    if (Option.isSome(directory)) yield* Effect.sync(() => process.chdir(directory.value))
  }),
)
