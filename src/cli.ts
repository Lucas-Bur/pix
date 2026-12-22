import { Layer } from "effect"
import { CliError, Command } from "effect/cli"

import {
  ProjectName,
  StayInStartDirectory,
  WorkingDirectory,
  WorkingDirectoryLive,
} from "./cli-cwd.js"
import { CliDisplayLive, JsonOutput } from "./cli-output.js"
import {
  aliasAddCommand,
  aliasListCommand,
  aliasRemoveCommand,
  makeAliasCommand,
  makeRunCommand,
} from "./commands/alias.js"
import { benchCommand } from "./commands/bench.js"
import { clearCacheCommand, makeCacheCommand } from "./commands/cache.js"
import { healCommand, makeConfigCommand } from "./commands/config.js"
import { indexCommand } from "./commands/index-cmd.js"
import { initCommand } from "./commands/init.js"
import { mcpCommand } from "./commands/mcp.js"
import {
  makeProjectCommand,
  projectListCommand,
  projectNameCommand,
  projectQueryCommand,
} from "./commands/project.js"
import { queryDefaultsCommand } from "./commands/query-defaults.js"
import { makeQueryCommand } from "./commands/query.js"
import { resetCommand } from "./commands/reset.js"
import { serverCommand } from "./commands/server.js"
import { setupCommand, showConfigCommand } from "./commands/settings.js"
import { statusCommand } from "./commands/status.js"
import { loadLayer } from "./layers/load-layer.js"
import { VERSION } from "./version.js"

const aliasLayer = loadLayer(() => import("./layers/alias-layer.js").then((m) => m.AliasLayer))
const configHealLayer = loadLayer(() =>
  import("./layers/config-heal-layer.js").then((m) => m.ConfigHealLayer),
)
const projectLayer = loadLayer(() =>
  import("./layers/project-layer.js").then((m) => m.ProjectLayer),
)
const queryLayer = loadLayer(() => import("./layers/query-layer.js").then((m) => m.QueryLayer))
const projectSearchLayer = loadLayer(() =>
  import("./layers/project-search-layer.js").then((m) => m.ProjectSearchLayer),
)
const cacheLayer = loadLayer(() => import("./layers/cache-layer.js").then((m) => m.CacheLayer))

const rootCommand = Command.make(
  "pix",
  {},
  () => new CliError.ShowHelp({ commandPath: ["pix"], errors: [] }),
).pipe(Command.withDescription("Local semantic code search for humans and AI agents"))

/** Root pix command tree. */
export const pixCommand = rootCommand.pipe(
  Command.withSubcommands([
    initCommand.pipe(
      Command.provide(loadLayer(() => import("./layers/init-layer.js").then((m) => m.InitLayer))),
      Command.provide(StayInStartDirectory),
    ),
    statusCommand.pipe(
      Command.provide(
        loadLayer(() => import("./layers/status-layer.js").then((m) => m.StatusLayer)),
      ),
    ),
    indexCommand.pipe(
      Command.provide(loadLayer(() => import("./layers/index-layer.js").then((m) => m.IndexLayer))),
    ),
    makeQueryCommand(queryLayer).pipe(Command.provide(projectSearchLayer)),
    resetCommand.pipe(
      Command.provide(loadLayer(() => import("./layers/reset-layer.js").then((m) => m.ResetLayer))),
    ),
    benchCommand.pipe(
      Command.provide(loadLayer(() => import("./layers/bench-layer.js").then((m) => m.BenchLayer))),
    ),
    makeConfigCommand([
      showConfigCommand.pipe(Command.provide(configHealLayer)),
      setupCommand.pipe(Command.provide(configHealLayer)),
      healCommand.pipe(Command.provide(configHealLayer)),
      queryDefaultsCommand.pipe(Command.provide(projectSearchLayer)),
    ]).pipe(Command.provide(configHealLayer)),
    makeAliasCommand([
      aliasAddCommand.pipe(Command.provide(aliasLayer)),
      aliasListCommand.pipe(Command.provide(aliasLayer)),
      aliasRemoveCommand.pipe(Command.provide(aliasLayer)),
    ]),
    makeRunCommand(queryLayer).pipe(
      Command.provide(aliasLayer),
      Command.provide(projectSearchLayer),
    ),
    makeCacheCommand([clearCacheCommand.pipe(Command.provide(cacheLayer))]),
    makeProjectCommand([
      projectListCommand.pipe(Command.provide(projectLayer)),
      projectNameCommand.pipe(Command.provide(projectLayer)),
      projectQueryCommand.pipe(Command.provide(queryLayer), Command.provide(StayInStartDirectory)),
    ]),
    mcpCommand,
    serverCommand.pipe(
      Command.provide(
        loadLayer(() => import("./layers/server-layer.js").then((m) => m.ServerLayer)),
      ),
    ),
  ]),
  Command.provide(CliDisplayLive),
  // Outermost, so the directory changes before any other layer reads it.
  Command.provide(WorkingDirectoryLive.pipe(Layer.provide(projectLayer))),
  Command.withGlobalFlags([JsonOutput, WorkingDirectory, ProjectName]),
)

/** Runnable pix CLI using arguments from the platform Stdio service. */
export const cli = Command.run(pixCommand, { version: VERSION })
