import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, describe, onTestFinished, vi } from "vitest"

import { Clipboard } from "../domain/ports.js"
import { formatError } from "../lib/errors/error-format.js"
import { ClipboardLive } from "./clipboard.js"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** Make shell scripts the only programs on PATH, so that no test reaches the real clipboard. */
const useTools = (platform: NodeJS.Platform, tools: Readonly<Record<string, string>>) =>
  Effect.promise(async () => {
    const directory = await mkdtemp(join(tmpdir(), "pix-clipboard-"))
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    for (const [name, script] of Object.entries(tools)) {
      await writeFile(join(directory, name), `#!/bin/sh\ncd "${directory}"\n${script}\n`)
      await chmod(join(directory, name), 0o755)
    }
    vi.stubEnv("PATH", directory)
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }))
    return directory
  })

const copy = Effect.gen(function* () {
  yield* (yield* Clipboard).copy("text")
}).pipe(Effect.provide(ClipboardLive.pipe(Layer.provide(NodeServices.layer))))

const copyError = copy.pipe(Effect.flip, Effect.map(formatError))

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const RETRY = "Try again in a terminal of your desktop session, or leave out --copy"

// The tools are shell scripts.
describe.skipIf(process.platform === "win32")("clipboard", () => {
  it.effect("copies with the first tool that works", () =>
    Effect.gen(function* () {
      const directory = yield* useTools("linux", {
        "wl-copy": "exit 1",
        xclip: "/bin/cat > copied",
      })
      yield* copy
      expect(yield* Effect.promise(() => readFile(join(directory, "copied"), "utf8"))).toBe("text")
    }),
  )

  it.effect("suggests an installation when no tool exists", () =>
    Effect.gen(function* () {
      yield* useTools("linux", {})
      expect(yield* copyError).toEqual({
        error: true,
        code: "CLIPBOARD_ERROR",
        message:
          "Nothing was copied, because no clipboard tool was found. Install wl-clipboard (Wayland), xclip, or xsel",
      })
    }),
  )

  it.effect.each([
    ["linux", "xclip"],
    ["darwin", "pbcopy"],
    ["win32", "powershell.exe"],
  ] as const)("on %s names the installed tool that failed", ([platform, tool]) =>
    Effect.gen(function* () {
      yield* useTools(platform, { [tool]: "exit 1" })
      expect(yield* copyError).toEqual({
        error: true,
        code: "CLIPBOARD_ERROR",
        message: `Nothing was copied, because ${tool} exited with code 1. ${RETRY}`,
      })
    }),
  )

  it.effect("stops a tool that hangs and ignores SIGTERM", () =>
    Effect.gen(function* () {
      const directory = yield* useTools("linux", {
        xclip: "trap '' TERM\necho $$ > starting\n/bin/mv starting pid\nexec /bin/sleep 60",
      })
      const pidFile = join(directory, "pid")
      const failure = yield* Effect.forkChild(copyError)
      yield* Effect.promise(() => vi.waitFor(() => access(pidFile), 5_000))
      yield* TestClock.adjust("10 seconds")
      expect((yield* Fiber.join(failure)).message).toBe(
        `Nothing was copied, because xclip did not finish within 10 seconds. ${RETRY}`,
      )
      expect(isRunning(Number(yield* Effect.promise(() => readFile(pidFile, "utf8"))))).toBe(false)
    }),
  )

  it.effect("keeps the background process that holds the clipboard on Linux", () =>
    Effect.gen(function* () {
      const directory = yield* useTools("linux", {
        xclip: "/bin/sleep 60 </dev/null >/dev/null 2>&1 &\necho $! > pid",
      })
      yield* copy
      const pid = Number(yield* Effect.promise(() => readFile(join(directory, "pid"), "utf8")))
      expect(isRunning(pid)).toBe(true)
      process.kill(pid)
    }),
  )
})
