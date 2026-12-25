import { Effect } from "effect"
import { Command } from "effect/cli"

import { CheckSetup } from "../application/check-setup.js"
import { WritesEventLog } from "../display/logging.js"
import { Display } from "../domain/ports.js"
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
  "model-directory": "Model directory",
  "embedding-cache": "Embedding cache",
  "user-directories": "User directories",
  "local-connections": "Local connections",
}

const formatCheck = ({ id, message, next }: SetupCheck) =>
  `${LABELS[id]}: ${message}${next === undefined ? "" : `\nNext: ${next}`}`

/** CLI command: pix doctor [--json] */
export const doctorCommand = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const checks = yield* d.spinner("Checking the setup...", (yield* CheckSetup).check)
    const inState = (state: SetupCheck["state"]) => checks.filter((check) => check.state === state)
    const problems = inState("problem")
    const warnings = inState("warning")

    yield* d.json({ ok: problems.length === 0, version: VERSION, root: process.cwd(), checks })
    yield* Effect.forEach(problems, (check) => d.log(`problem · ${formatCheck(check)}`, "error"))
    yield* Effect.forEach(warnings, (check) => d.log(`warning · ${formatCheck(check)}`, "warn"))
    yield* d.text(["In order:", ...inState("ok").map(formatCheck)].join("\n"))
    const summary = `Problems: ${problems.length}, warnings: ${warnings.length}`
    yield* d.log(summary, problems.length === 0 ? "success" : "error")
    if (problems.length > 0) return yield* Effect.fail(markReported(new Error(summary)))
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
