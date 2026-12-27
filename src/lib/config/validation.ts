import { Effect, Schema, SchemaIssue } from "effect"

import type { Config } from "../../domain/config.js"
import { ChunkValidationError, ConfigValidationError } from "../../domain/errors.js"
import type { IndexOptions } from "../../domain/ports.js"

interface ValidationEntry {
  readonly path: string
  readonly message: string
}

const mergeMessages = (messages: readonly string[]): string => {
  if (messages.length === 1) return messages[0]
  const uniq = [...new Set(messages)]
  if (uniq.every((m) => m.startsWith("Expected"))) {
    const actualMatch = uniq[0].match(/actual (.+)$/)
    const actual = actualMatch ? actualMatch[1] : ""
    const expected = uniq
      .map((m) => m.replace(/^Expected /, "").replace(/, actual .+$/, ""))
      .join(" | ")
    return `Expected ${expected}, actual ${actual}`
  }
  return uniq.join("\n")
}

/** Name the valid settings next to an unknown one, so that a typo is easy to correct. */
const describeIssue: SchemaIssue.LeafHook = (issue) =>
  issue._tag === "UnexpectedKey" && issue.ast._tag === "Objects"
    ? `Unknown setting. Valid names: ${issue.ast.propertySignatures.map(({ name }) => String(name)).join(", ")}`
    : SchemaIssue.defaultLeafHook(issue)

const formatSchemaErrors = (error: Schema.SchemaError): ReadonlyArray<ValidationEntry> => {
  const formatter = SchemaIssue.makeFormatterStandardSchemaV1({ leafHook: describeIssue })
  const result = formatter(error.issue) as {
    issues: ReadonlyArray<{ message: string; path?: ReadonlyArray<PropertyKey> }>
  }
  const byPath = new Map<string, string[]>()
  for (const issue of result.issues) {
    const path = issue.path?.map((p) => String(p)).join(".") ?? ""
    if (!byPath.has(path)) byPath.set(path, [])
    byPath.get(path)!.push(issue.message)
  }
  return Array.from(byPath.entries()).map(([path, messages]) => ({
    path,
    message: mergeMessages(messages),
  }))
}

/** Error for a config file with these invalid fields. */
export const invalidConfig = (errors: readonly ValidationEntry[]) => {
  const problems = errors.map(({ path, message }) => (path ? `${path}: ${message}` : message))
  return new ConfigValidationError({
    message: `Invalid .pix/config.json. ${problems.join("; ")}\nFix the file, or delete it to start with the defaults.`,
    errors,
  })
}

/** Clamp a number to be at least `min`. Returns the clamped value. */
const clampPositive = (value: number, min = 1): number => Math.max(min, value)

/**
 * Decode an unknown value against a schema, converting schema-level errors into the project's
 * `ConfigValidationError` so callers see a single failure type. Names that the schema does not have
 * are errors, too.
 *
 * The decoder is restricted to schemas that need no services, which keeps the returned Effect
 * independent of the runtime environment.
 */
export const decodeObjectWithErrors = <A>(
  schema: Schema.Decoder<A, never>,
  value: unknown,
): Effect.Effect<A, ConfigValidationError> =>
  Schema.decodeUnknownEffect(schema)(value, { errors: "all", onExcessProperty: "error" }).pipe(
    Effect.mapError((error) => invalidConfig(formatSchemaErrors(error))),
  )

export const clampTopK = (
  value: number,
  min: number,
  max: number,
): { value: number; clamped: boolean } => {
  if (!Number.isFinite(value)) return { value: min, clamped: true }
  if (value < min) return { value: min, clamped: true }
  if (value > max) return { value: max, clamped: true }
  return { value, clamped: false }
}

export const buildChunkValidationErrors = (
  malformedLines: number,
): readonly ChunkValidationError[] =>
  malformedLines > 0
    ? [
        new ChunkValidationError({
          message: `Skipped ${malformedLines} malformed persisted chunk record(s)`,
          errors: [
            {
              path: ".pix/index.db",
              message: `${malformedLines} record(s) failed schema validation`,
            },
          ],
        }),
      ]
    : []

export interface EffectiveConfig {
  readonly batchSize: number
  readonly chunkTokens: number | undefined
  readonly concurrency: number
  readonly skipExtensions: readonly string[]
  readonly ignoredPaths: readonly string[]
  readonly ignoreGitignore: boolean
}

export const mergeConfig = (opts: IndexOptions, config: Config): EffectiveConfig => {
  const batchSize = clampPositive(opts.batchSize ?? config.embedder.batchSize)
  const concurrency = clampPositive(opts.chunkConcurrency ?? config.chunkConcurrency)
  const requestedChunkTokens = opts.chunkTokens ?? config.chunkTokens
  const chunkTokens =
    requestedChunkTokens === undefined ? undefined : clampPositive(requestedChunkTokens)
  const skipExtensions = opts.skipExtensions
    ? [...config.skipExtensions, ...opts.skipExtensions]
    : config.skipExtensions
  const ignoredPaths = opts.ignorePaths
    ? [...config.ignoredPaths, ...opts.ignorePaths]
    : config.ignoredPaths
  const ignoreGitignore = opts.ignoreGitignore ?? config.ignoreGitignore

  return { batchSize, chunkTokens, concurrency, skipExtensions, ignoredPaths, ignoreGitignore }
}
