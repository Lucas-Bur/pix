import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

import { Effect } from "effect"

/** Write one run as JSON and Markdown below `benchmarks/results` and return the JSON path. */
export const writeResult = (
  prefix: string,
  artifact: { readonly generatedAt: string },
  report: string,
): Effect.Effect<string, Error> => {
  const directory = path.resolve("benchmarks/results")
  const stem = path.join(directory, `${prefix}-${artifact.generatedAt.replaceAll(":", "-")}`)
  return Effect.tryPromise({
    try: async () => {
      await mkdir(directory, { recursive: true })
      await writeFile(`${stem}.json`, `${JSON.stringify(artifact, null, 2)}\n`, "utf8")
      await writeFile(`${stem}.md`, report, "utf8")
      return `${stem}.json`
    },
    catch: (cause) => new Error(`Could not write benchmark result ${stem}`, { cause }),
  })
}
