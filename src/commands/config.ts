import { Effect, Option } from "effect"
import { Command } from "effect/cli"

import { JsonOutput } from "../cli-output.js"
import { configureProject, setupFlags, showProjectConfig } from "./settings.js"

/**
 * Build the config namespace. Subcommands are supplied by the caller so cli.ts can provide layers
 * to the leaves while the unit tests pass raw leaves (whose services come from testLayer).
 */
export const makeConfigCommand = <const Subcommands extends readonly any[]>(
  subcommands: Subcommands,
) =>
  Command.make("config", setupFlags, (input) =>
    Effect.gen(function* () {
      const json = yield* JsonOutput
      const hasFlags = Object.values(input).some((value) => Option.isSome<unknown>(value))
      return yield* !hasFlags && (json || !process.stdin.isTTY)
        ? showProjectConfig
        : configureProject(input)
    }),
  ).pipe(
    Command.withSubcommands(subcommands),
    Command.withDescription("Show and change the pix settings of this project"),
    Command.withShortDescription("Manage project settings"),
    Command.withExamples([
      { command: "pix config", description: "Open the project settings menu" },
      {
        command: "pix config --model f2llm-v2-80m",
        description: "Select a local embedding model",
      },
      { command: "pix config --reranker on", description: "Switch the reranker on" },
      {
        command: "pix config --lower-tests on",
        description: "Rank test files a little lower than other files",
      },
      {
        command: 'pix config --test-path "*.servertest.ts" --test-path fixtures/',
        description: "Do the same and add test files with names of your own",
      },
    ]),
  )
