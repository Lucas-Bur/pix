import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect } from "effect"
import { CliConfig } from "effect/cli"

import { PixCliConfig } from "./cli-config.js"
import { CliPresenterLive, reportDefect, reportUnhandled } from "./cli-errors.js"
import { cli } from "./cli.js"
import { setupTerminalCleanup } from "./display/terminalCleanup.js"
import { ModelServerEntry } from "./domain/model-server.js"

setupTerminalCleanup()

// The reader is gone, as with `pix query ... | head -3`. There is nobody left to report it to, but
// the command still has to finish, because an exit here would leave its llama-server running.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error
})

const main = cli.pipe(
  Effect.catch(reportUnhandled),
  Effect.catchDefect(reportDefect),
  Effect.provide(CliPresenterLive),
  Effect.provideService(CliConfig.CliConfig, PixCliConfig),
  Effect.provideService(ModelServerEntry, process.argv[1]),
  Effect.provide(NodeServices.layer),
)

NodeRuntime.runMain(main)
