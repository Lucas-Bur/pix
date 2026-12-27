import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { createInterface } from "node:readline"

import { Schema } from "effect"
import { onTestFinished } from "vitest"

import { QueryOutputSchema } from "../../src/domain/query.js"
import { modelDirectory } from "../../src/lib/model-directory.js"

const REPOSITORY = resolve(import.meta.dirname, "../..")
const CLI = join(REPOSITORY, "dist/index.mjs")

/** Below the test timeout, so that a hanging pix process still stops its llama-servers. */
const PROCESS_TIMEOUT_MS = 540_000

const decodeQueryOutput = Schema.decodeUnknownSync(Schema.fromJsonString(QueryOutputSchema))

/**
 * Environment that shares only the downloaded models with the user. The project registry and the
 * embedding cache go to `cache`. Without a keep-alive time, every pix process starts its own
 * llama-servers and stops them at its end.
 */
const isolatedEnvironment = (cache: string) => ({
  ...process.env,
  XDG_CACHE_HOME: cache,
  LOCALAPPDATA: cache,
  PIX_EMBEDDING_CACHE: join(cache, "embeddings.db"),
  PIX_MODEL_DIR: resolve(modelDirectory()),
  PIX_PARSER_DIR: join(cache, "parsers"),
  PIX_QUERY_LOG: join(cache, "queries"),
  PIX_KEEP_ALIVE: "0",
})

/** Copy a fixture project to a temporary directory and return functions that run pix in it. */
export const openFixture = async (name: string) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "pix-e2e-")))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, name)
  await cp(join(REPOSITORY, "tests/fixtures", name), root, { recursive: true })
  // No test may change the clipboard of the user. These tools come first and always fail.
  const tools = join(directory, "tools")
  await mkdir(tools)
  for (const tool of ["wl-copy", "xclip", "xsel", "pbcopy", "powershell.exe"]) {
    await writeFile(join(tools, tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  }
  const cache = join(directory, "cache")
  const env = isolatedEnvironment(cache)
  const options = {
    cwd: root,
    env: { ...env, PATH: `${tools}${delimiter}${process.env.PATH ?? ""}` },
  }

  /** Run a command with `--json` and return its exit code and output. */
  const run = (...args: readonly string[]) =>
    new Promise<{
      readonly exitCode: number | null
      readonly stdout: string
      readonly stderr: string
    }>((done) => {
      const child = execFile(
        process.execPath,
        [CLI, ...args, "--json"],
        { ...options, timeout: PROCESS_TIMEOUT_MS },
        (_error, stdout, stderr) => done({ exitCode: child.exitCode, stdout, stderr }),
      )
      // A slow reader, so that output which pix has not written before its exit is missing.
      child.stdout?.on("data", () => {
        child.stdout?.pause()
        setTimeout(() => child.stdout?.resume(), 50)
      })
    })

  const succeed = async (...args: readonly string[]) => {
    const { exitCode, stdout, stderr } = await run(...args)
    if (exitCode === 0) return stdout
    throw new Error(`pix ${args.join(" ")} exited with ${exitCode}: ${stdout}\n${stderr}`)
  }

  /** Run a command that has to succeed and print exactly one JSON value. */
  const json = async (...args: readonly string[]): Promise<unknown> =>
    JSON.parse(await succeed(...args))

  /** Search the project and check the response against the published schema. */
  const query = async (text: string) => decodeQueryOutput(await succeed("query", text))

  /**
   * Start `pix mcp`. `close` ends its input and returns the exit code. Until the first `receive`,
   * nobody reads the output of `child`.
   */
  const startMcp = () => {
    const child = spawn(process.execPath, [CLI, "mcp"], {
      ...options,
      timeout: PROCESS_TIMEOUT_MS,
      stdio: ["pipe", "pipe", "inherit"],
    })
    const exit = once(child, "exit")
    // Windows cannot remove the directory while the process still uses it.
    onTestFinished(async () => {
      child.kill()
      await exit
    })
    let lines: AsyncIterator<string, undefined> | undefined
    const send = (message: object) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
    const receive = async (): Promise<unknown> => {
      lines ??= createInterface({ input: child.stdout })[Symbol.asyncIterator]()
      const line = await lines.next()
      if (line.done) throw new Error("pix mcp closed its output")
      return JSON.parse(line.value)
    }
    const close = async () => {
      child.stdin.end()
      await exit
      return child.exitCode
    }
    return { child, send, receive, close }
  }

  /** Entries that pix wrote to the query log. */
  const readQueryLog = async (): Promise<readonly unknown[]> => {
    const log = join(cache, "queries")
    const days = await Promise.all(
      (await readdir(log)).sort().map((file) => readFile(join(log, file), "utf8")),
    )
    return days.flatMap((day) =>
      day
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    )
  }

  return { root, cache, run, json, query, startMcp, readQueryLog }
}
