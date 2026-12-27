import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { afterEach, vi } from "vitest"

import { Clipboard } from "../domain/ports.js"
import { formatError } from "../lib/errors/error-format.js"
import { ClipboardLive } from "./clipboard.js"

afterEach(() => vi.unstubAllGlobals())

/** Copy on a platform where every clipboard command exits with code 1. */
const failToCopy = (platform: NodeJS.Platform) => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }))
  const spawner = Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {
    exitCode: () => Effect.succeed(ChildProcessSpawner.ExitCode(1)),
  })
  return Effect.gen(function* () {
    return formatError(yield* Effect.flip((yield* Clipboard).copy("text")))
  }).pipe(Effect.provide(ClipboardLive.pipe(Layer.provide(spawner))))
}

it.effect("a failed copy on Linux names the tools to install", () =>
  Effect.gen(function* () {
    expect(yield* failToCopy("linux")).toMatchObject({
      code: "CLIPBOARD_ERROR",
      message:
        "Nothing was copied, because no clipboard tool works. Install wl-clipboard (Wayland), xclip, or xsel",
    })
  }),
)

it.effect.each([
  ["darwin", "pbcopy"],
  ["win32", "powershell.exe"],
] as const)("a failed copy on %s names the command and the next step", ([platform, command]) =>
  Effect.gen(function* () {
    expect(yield* failToCopy(platform)).toMatchObject({
      code: "CLIPBOARD_ERROR",
      message: "Nothing was copied. Try again, or leave out --copy",
      cause: `Clipboard command "${command}" exited with code 1`,
    })
  }),
)
