import { Effect, Predicate, Runtime } from "effect"

import { Display } from "../../domain/ports.js"

/**
 * Maps Data.TaggedError _tag values to JSON error codes for structured output. Used by formatError
 * to produce the spec-mandated `{ error: true, code, message }` format.
 */
const errorCodes: Record<string, string> = {
  ConfigError: "CONFIG_ERROR",
  ConfigNotFoundError: "CONFIG_NOT_FOUND",
  ConfigMalformedError: "CONFIG_MALFORMED",
  ConfigValidationError: "CONFIG_VALIDATION_ERROR",
  ChunkValidationError: "CHUNK_VALIDATION_ERROR",
  NoIndexError: "NO_INDEX",
  DiskFullError: "DISK_FULL",
  StoreError: "STORE_ERROR",
  ProjectSearchError: "PROJECT_SEARCH_ERROR",
  PlaceError: "PLACE_ERROR",
  ModelLoadError: "MODEL_LOAD_ERROR",
  InferenceError: "INFERENCE_ERROR",
  ModelMismatchError: "MODEL_MISMATCH",
  ParserError: "PARSER_ERROR",
  InteractiveError: "INTERACTIVE_ERROR",
  TokenLimitError: "TOKEN_LIMIT",
  OversizedChunkError: "OVERSIZED_CHUNK",
  VectorDecodeError: "VECTOR_DECODE_ERROR",
  ClipboardError: "CLIPBOARD_ERROR",
  AliasStoreError: "ALIAS_STORE_ERROR",
  AliasValidationError: "ALIAS_VALIDATION_ERROR",
  AliasNotFoundError: "ALIAS_NOT_FOUND",
  UnsupportedFormat: "UNSUPPORTED_FORMAT",
  ExtractionFailed: "EXTRACTION_FAILED",
  UnreadableFile: "UNREADABLE_FILE",
}

/** Structured error printed by `--json`. */
export interface FormattedError {
  readonly error: true
  readonly code: string
  readonly message: string
  /** Message of the underlying error, when there is one. */
  readonly cause?: string
  /** Optional context fields carried over from the source error when present and string-shaped. */
  readonly model?: string
  readonly configModel?: string
  readonly indexModel?: string
  readonly file?: string
  readonly path?: string
}

/** Message at the end of a chain of causes, which names what the system or a library said. */
export const rootMessage = (cause: unknown): string => {
  let current = cause
  const visited = new Set<unknown>()
  while (
    Predicate.hasProperty(current, "cause") &&
    current.cause !== undefined &&
    !visited.has(current.cause)
  ) {
    visited.add(current)
    current = current.cause
  }
  return Predicate.isError(current) ? current.message : String(current)
}

/** Format an error as `{ error: true, code, message }` with its cause and context fields. */
export const formatError = (error: unknown): FormattedError => {
  if (typeof error === "string") {
    return { error: true, code: "STRING_ERROR", message: error }
  }
  if (!error || typeof error !== "object") {
    return { error: true, code: "UNKNOWN", message: "Unknown error" }
  }

  const err = error as Record<string, unknown>
  const tag = typeof err._tag === "string" ? err._tag : "UNKNOWN"
  const message = typeof err.message === "string" && err.message ? err.message : "Unknown error"
  const cause = err.cause === undefined ? undefined : rootMessage(err.cause)

  const context: Record<string, unknown> = {}
  if (typeof err.model === "string") context.model = err.model
  if (typeof err.configModel === "string") context.configModel = err.configModel
  if (typeof err.indexModel === "string") context.indexModel = err.indexModel
  if (typeof err.file === "string") context.file = err.file
  if (typeof err.path === "string") context.path = err.path

  return {
    error: true,
    code: errorCodes[tag] ?? "UNKNOWN",
    message,
    ...(cause && !message.includes(cause) && { cause }),
    ...context,
  }
}

/** Message of an error together with the cause that it does not mention itself. */
export const errorText = ({ message, cause }: Pick<FormattedError, "message" | "cause">): string =>
  cause ? `${message}: ${cause}` : message

/** Tell the main runner that the user has already seen this error, so it does not log it again. */
export const markReported = <E>(error: E): E => {
  if (typeof error === "object" && error !== null) {
    Object.assign(error, { [Runtime.errorReported]: false })
  }
  return error
}

/** Whether the user has already seen this error, see {@link markReported}. */
export const isReported = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  Runtime.errorReported in error &&
  error[Runtime.errorReported] === false

/**
 * Log the error to Display in human + agent format, then re-fail to preserve non-zero exit code. A
 * command that already printed the error together with its results marks it with `markReported`.
 */
export const reportError = <E>(error: E): Effect.Effect<never, E, Display> =>
  Effect.gen(function* () {
    if (isReported(error)) return yield* Effect.fail(error)
    const d = yield* Display
    const formatted = formatError(error)
    const { code, message } = formatted
    // The cause can quote text that was sent to a server, so the event log does not get it.
    yield* d.log(`${code}: ${errorText(formatted)}`, "error", `${code}: ${message}`)
    yield* d.json(formatted)
    return yield* Effect.fail(markReported(error))
  })
