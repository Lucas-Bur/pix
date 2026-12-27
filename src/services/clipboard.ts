import { Effect, Layer, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

import { ClipboardError } from "../domain/errors.js"
import { Clipboard } from "../domain/ports.js"

interface ClipboardCommand {
  readonly command: string
  readonly args: readonly string[]
}

/** `clip.exe` reads the text in the code page of the console, which breaks umlauts. */
const WINDOWS_COPY = {
  command: "powershell.exe",
  args: [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8); Set-Clipboard -Value $reader.ReadToEnd()",
  ],
} satisfies ClipboardCommand

const commandForPlatform = (): readonly ClipboardCommand[] => {
  switch (process.platform) {
    case "win32":
      return [WINDOWS_COPY]
    case "darwin":
      return [{ command: "pbcopy", args: [] }]
    default:
      return [
        { command: "wl-copy", args: [] },
        { command: "xclip", args: ["-selection", "clipboard"] },
        { command: "xsel", args: ["--clipboard", "--input"] },
        // Works in WSL without any Linux clipboard.
        WINDOWS_COPY,
      ]
  }
}

const stdinFromText = (text: string) => Stream.fromIterable([text]).pipe(Stream.encodeText)

const runClipboardCommand = (
  spawner: typeof ChildProcessSpawner.ChildProcessSpawner.Service,
  text: string,
  spec: ClipboardCommand,
): Effect.Effect<void, ClipboardError> =>
  Effect.gen(function* () {
    const exitCode = yield* spawner
      .exitCode(
        ChildProcess.make(spec.command, spec.args, {
          stdin: stdinFromText(text),
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new ClipboardError({
              message: `Clipboard command "${spec.command}" failed to start`,
              cause,
            }),
        ),
        Effect.timeout("10 seconds"),
        Effect.catchTag("TimeoutError", () =>
          Effect.fail(
            new ClipboardError({
              message: `Clipboard command "${spec.command}" timed out`,
            }),
          ),
        ),
      )

    if (exitCode !== 0) {
      return yield* new ClipboardError({
        message: `Clipboard command "${spec.command}" exited with code ${exitCode}`,
      })
    }
  })

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const copy = (text: string): Effect.Effect<void, ClipboardError> => {
    const [first, ...rest] = commandForPlatform()
    const initial = runClipboardCommand(spawner, text, first)
    const copied = rest.reduce(
      (effect, spec) => effect.pipe(Effect.catch(() => runClipboardCommand(spawner, text, spec))),
      initial,
    )
    const message =
      process.platform === "linux"
        ? "Nothing was copied, because no clipboard tool works. Install wl-clipboard (Wayland), xclip, or xsel"
        : "Nothing was copied. Try again, or leave out --copy"
    return copied.pipe(Effect.mapError((cause) => new ClipboardError({ message, cause })))
  }

  return { copy } as const
})

export const ClipboardLive = Layer.effect(Clipboard, make)
