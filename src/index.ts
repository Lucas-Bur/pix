import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect } from "effect"
import { CliConfig } from "effect/cli"

import { PixCliConfig } from "./cli-config.js"
import { CliPresenterLive, reportUnhandled } from "./cli-errors.js"
import { cli } from "./cli.js"
import { setupTerminalCleanup } from "./display/terminalCleanup.js"
import { ModelServerEntry } from "./domain/model-server.js"

setupTerminalCleanup()

const main = cli.pipe(
  Effect.catch(reportUnhandled),
  Effect.provide(CliPresenterLive),
  Effect.provideService(CliConfig.CliConfig, PixCliConfig),
  Effect.provideService(ModelServerEntry, process.argv[1]),
  Effect.provide(NodeServices.layer),
)

NodeRuntime.runMain(main)
