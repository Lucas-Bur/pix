import { Effect } from "effect"
import { CliError, Command } from "effect/cli"

import { Display, ModelServer } from "../domain/ports.js"

const control = (action: "status" | "stop") =>
  Effect.gen(function* () {
    const d = yield* Display
    const status = yield* (yield* ModelServer)[action]
    const stopped = action === "stop"
    yield* d.json({ running: status !== null && !stopped, ...status })
    if (!status) return yield* d.log("The model server is not running.", "info")
    yield* d.log(
      `${stopped ? "Stopped the model server" : "The model server is running"} (process ${status.pid}).`,
      stopped ? "success" : "info",
    )
    yield* Effect.forEach(status.models, ({ model, useCpu, clients }) =>
      d.log(`${model}${useCpu ? " on the CPU" : ""}: used by ${clients} pix process(es)`, "info"),
    )
  })

const statusCommand = Command.make("status", {}, () => control("status")).pipe(
  Command.withDescription("Show the loaded models and how many pix processes use them"),
  Command.withExamples([
    { command: "pix server status", description: "See which models take memory" },
  ]),
)

const stopCommand = Command.make("stop", {}, () => control("stop")).pipe(
  Command.withDescription(
    "Unload all models and stop the background process. The next command that needs a model starts it again",
  ),
  Command.withExamples([
    {
      command: "pix server stop",
      description: "Free the memory now, or apply changed environment variables",
    },
  ]),
)

const runCommand = Command.make("run", {}, () =>
  Effect.flatMap(ModelServer, (server) => server.run),
).pipe(
  Command.withDescription("Host the models in this process. Pix starts this itself when needed."),
)

/** CLI command: pix server status|stop|run */
export const serverCommand = Command.make(
  "server",
  {},
  () => new CliError.ShowHelp({ commandPath: ["pix", "server"], errors: [] }),
).pipe(
  Command.withSubcommands([statusCommand, stopCommand, runCommand]),
  Command.withDescription(
    "Manage the background process that keeps llama.cpp models loaded between commands",
  ),
  Command.withShortDescription("Manage the background model server"),
)
