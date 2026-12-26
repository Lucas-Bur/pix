import { expect, it } from "@effect/vitest"
import { Console, Effect } from "effect"
import { GlobalFlag } from "effect/cli"

import { runCommand } from "../tests/test-utils/command.js"
import { memoryFsLayer } from "../tests/test-utils/memfs.js"
import { PixCliConfig } from "./cli-config.js"
import { pixCommand } from "./cli.js"

const captureHelp = (args: readonly string[]) => {
  const output: string[] = []
  const testConsole: Console.Console = Object.assign(Object.create(console), {
    log: (...values: ReadonlyArray<unknown>) => {
      output.push(values.join(" "))
    },
  })

  return runCommand(pixCommand)([...args]).pipe(
    Effect.provideService(Console.Console, testConsole),
    Effect.provide(memoryFsLayer({})),
    Effect.exit,
    Effect.map(() => output.join("")),
  )
}

it.effect("root help describes the CLI and its subcommands", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["--help"])

    expect(help).toContain("Local semantic code search for humans and AI agents")
    expect(help).toContain("Refresh the local semantic index")
    expect(help).toContain("Search the indexed project")
    expect(help).toContain("Find copies of a place and related code")
    expect(help).toContain("Run the MCP server over stdio")
    expect(help).toContain("query, q")
    expect(help).toContain("--json, -j")
    expect(help).not.toContain("--log-level")
  }),
)

it.effect("namespace commands render their generated help when no subcommand is selected", () =>
  Effect.gen(function* () {
    const root = yield* captureHelp([])
    const alias = yield* captureHelp(["alias"])
    const config = yield* captureHelp(["config", "--help"])
    const cache = yield* captureHelp(["cache"])

    expect(root).toContain("pix <subcommand>")
    expect(alias).toContain("pix alias <subcommand>")
    expect(alias).toContain("Save a query alias")
    expect(config).toContain("pix config <subcommand>")
    expect(config).toContain("Show and change the pix settings of this project")
    expect(cache).toContain("pix cache <subcommand>")
    expect(cache).toContain("Delete cached embeddings")
  }),
)

it.effect("query help documents flag meaning, units, defaults, and examples", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["query", "--help"])

    expect(help).toContain("--top, -n COUNT")
    expect(help).toContain("--copy, -c")
    expect(help).toContain("--alias, -a NAME")
    expect(help).toContain("clamped to 1-100 (default: 5)")
    expect(help).toContain("--ignore-path PATTERN")
    expect(help).toContain("may be repeated")
    expect(help).toContain("--content")
    expect(help).toContain("disable with --no-content")
    expect(help).toContain('pix query "authentication middleware" --top 5')
  }),
)

it.effect("query command alias renders the canonical command help", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["q", "--help"])

    expect(help).toContain("pix query")
    expect(help).toContain("Search code and documents by meaning and by words")
    expect(help).toContain("pix config --lower-tests on")
  }),
)

it.effect("index help documents resource controls and canonical repeated flags", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["index", "--help"])

    expect(help).toContain("--batch-size, -b COUNT")
    expect(help).toContain("Chunks embedded in one batch")
    expect(help).toContain("--chunk-tokens, -t TOKENS")
    expect(help).toContain("--skip-extension, -s EXTENSION")
    expect(help).toContain("--ignore-path PATTERN")
    expect(help).toContain("The flags apply to this run only")
    expect(help).toContain("with its leading dot")
  }),
)

it.effect("mcp help names a client command and config help the rank of tests", () =>
  Effect.gen(function* () {
    const mcp = yield* captureHelp(["mcp", "--help"])
    const config = yield* captureHelp(["config", "--help"])

    expect(mcp).toContain("claude mcp add --scope project pix -- pix mcp")
    expect(config).toContain("--lower-tests")
    expect(config).toContain("come before the code they test")
  }),
)

it.effect("doctor help documents its exit code and the difference to pix status", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["doctor", "--help"])

    expect(help).toContain("Changes and downloads nothing")
    expect(help).toContain("The exit code is 1 only if a problem keeps pix from searching")
    expect(help).toContain("run pix status")
    expect(help).toContain("pix doctor --json")
  }),
)

it.effect("bench help documents list formats, units, defaults, and examples", () =>
  Effect.gen(function* () {
    const help = yield* captureHelp(["bench", "--help"])

    expect(help).toContain("--batch-size COUNT")
    expect(help).toContain("--sparse-batch-size COUNT")
    expect(help).toContain("--timeout SECONDS")
    expect(help).toContain("default: 60")
    expect(help).toContain("pix bench --apply")
  }),
)

it("runner retains useful built-ins without the unused log-level flag", () => {
  expect(PixCliConfig.builtIns).toEqual([
    GlobalFlag.Help,
    GlobalFlag.Version,
    GlobalFlag.Wizard,
    GlobalFlag.Completions,
  ])
})

it.effect("generated completions expose --no-content without a double negation", () =>
  Effect.gen(function* () {
    const completions = yield* captureHelp(["--completions", "bash"])

    expect(completions).toContain("--no-content")
    expect(completions).not.toContain("--no-no-content")
  }),
)
