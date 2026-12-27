import { Effect, Layer, Result, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

import { ClipboardError } from "../domain/errors.js"
import { Clipboard } from "../domain/ports.js"
import { rootMessage } from "../lib/errors/error-format.js"
import { isPlatformReason } from "../lib/errors/platform-error.js"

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

/** Copy with one tool. The message completes the sentence "Nothing was copied, because ...". */
const runClipboardCommand = (
  spawner: typeof ChildProcessSpawner.ChildProcessSpawner.Service,
  text: string,
  { command, args }: ClipboardCommand,
): Effect.Effect<void, ClipboardError> =>
  Effect.gen(function* () {
    const exitCode = yield* spawner
      .exitCode(
        ChildProcess.make(command, args, {
          stdin: stdinFromText(text),
          stdout: "ignore",
          stderr: "ignore",
          // xclip and wl-copy leave a process behind that holds the clipboard. In a process group of
          // its own, Effect would stop it after a successful copy.
          detached: false,
          // Without it, a tool that ignores SIGTERM would block pix forever.
          forceKillAfter: "1 second",
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new ClipboardError({ message: `${command} failed: ${rootMessage(cause)}`, cause }),
        ),
        Effect.timeout("10 seconds"),
        Effect.catchTag("TimeoutError", () =>
          Effect.fail(
            new ClipboardError({ message: `${command} did not finish within 10 seconds` }),
          ),
        ),
      )

    if (exitCode !== 0) {
      return yield* new ClipboardError({ message: `${command} exited with code ${exitCode}` })
    }
  })

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const copy = (text: string): Effect.Effect<void, ClipboardError> =>
    Effect.gen(function* () {
      const failures: ClipboardError[] = []
      for (const command of commandForPlatform()) {
        const result = yield* Effect.result(runClipboardCommand(spawner, text, command))
        if (Result.isSuccess(result)) return
        failures.push(result.failure)
      }
      // The first installed tool is the one that the user expects to work.
      const cause = failures.find((failure) => !isPlatformReason(failure.cause, "NotFound"))
      if (cause === undefined && process.platform === "linux") {
        return yield* new ClipboardError({
          message:
            "Nothing was copied, because no clipboard tool was found. Install wl-clipboard (Wayland), xclip, or xsel",
        })
      }
      const reason = cause ?? failures[0]
      return yield* new ClipboardError({
        message: `Nothing was copied, because ${reason?.message}. Try again in a terminal of your desktop session, or leave out --copy`,
        cause: reason,
      })
    })

  return { copy } as const
})

export const ClipboardLive = Layer.effect(Clipboard, make)
