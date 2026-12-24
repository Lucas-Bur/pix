import { Effect } from "effect"
import { Command } from "effect/cli"

import { CheckSetup } from "../application/check-setup.js"
import { WritesEventLog } from "../display/logging.js"
import { Display, type DisplaySeverity } from "../domain/ports.js"
import type { SetupCheck, SetupCheckId } from "../domain/setup.js"
import { markReported } from "../lib/errors/error-format.js"
import { VERSION } from "../version.js"

const LABELS: Readonly<Record<SetupCheckId, string>> = {
  runtime: "Installation",
  settings: "Settings",
  aliases: "Aliases",
  "project-directory": "Project directory",
  index: "Index",
  "skipped-files": "Skipped files",
  parsers: "Parsers",
  "llama-server": "llama.cpp",
  "dense-model": "Dense model",
  "sparse-model": "Sparse model",
  reranker: "Reranker",
  "model-server": "Background model server",
  "model-directory": "Model directory",
  "embedding-cache": "Embedding cache",
  "user-directories": "User directories",
  "local-connections": "Local connections",
}

const SEVERITIES: Readonly<Record<SetupCheck["state"], DisplaySeverity>> = {
  ok: "success",
  warning: "warn",
  problem: "error",
}

const formatCheck = ({ id, state, message, next }: SetupCheck) =>
  `${state} · ${LABELS[id]}: ${message}${next === undefined ? "" : `\nNext: ${next}`}`

/** CLI command: pix doctor [--json] */
export const doctorCommand = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const checks = yield* d.spinner("Checking the setup...", (yield* CheckSetup).check)
    const count = (state: SetupCheck["state"]) =>
      checks.filter((check) => check.state === state).length
    const problems = count("problem")

    yield* d.json({ ok: problems === 0, version: VERSION, root: process.cwd(), checks })
    yield* Effect.forEach(checks, (check) => d.log(formatCheck(check), SEVERITIES[check.state]))
    const summary = `Problems: ${problems}, warnings: ${count("warning")}`
    yield* d.log(summary, problems === 0 ? "success" : "error")
    if (problems > 0) return yield* Effect.fail(markReported(new Error(summary)))
  }).pipe(Effect.provideService(WritesEventLog, false)),
).pipe(
  Command.withDescription(
    "Check the installation, settings, index, parsers, llama.cpp, models, and directories, and name the next step for everything that is wrong. Changes and downloads nothing. The exit code is 1 only if a problem keeps pix from searching. For the size and content of the index, run pix status",
  ),
  Command.withShortDescription("Check whether everything pix needs is in order"),
  Command.withExamples([
    { command: "pix doctor", description: "Check pix in the current project" },
    { command: "pix doctor -C ../api", description: "Check pix in another project" },
    { command: "pix doctor --json", description: "Get the same checks for a script" },
  ]),
)
