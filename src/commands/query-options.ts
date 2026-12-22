import { Option } from "effect"
import { Argument, Flag } from "effect/cli"

import { NonNegativeIntSchema, PositiveIntSchema } from "../domain/numeric.js"
import { QUERY_DEFAULTS, type QueryOptionsSchema, type SavedQueryOptions } from "../domain/query.js"
import { PRODUCTION_PROFILE_NAMES, type ProductionProfileName } from "../domain/retrieval.js"
import { NonEmptyTextSchema } from "../domain/text.js"

type QueryOptionName = keyof typeof QueryOptionsSchema.Type

/** Limit a command to matching files. Also available as `--include`. */
export const onlyPathFlag = (description: string) =>
  Flag.String("only-path").pipe(
    Flag.withAlias("include"),
    Flag.withMetavar("PATTERN"),
    Flag.withDescription(description),
    Flag.atLeast(0),
  )

/** Projects to search. */
const rootFlag = (description: string) =>
  Flag.String("root").pipe(
    Flag.withAlias("r"),
    Flag.withMetavar("PROJECT"),
    Flag.withDescription(description),
    Flag.atLeast(0),
  )

/** Query flags that may be saved in an alias or as defaults. */
export const queryAliasFlags = {
  root: rootFlag(
    "Save this project to search: a directory relative to the project, a name, or 'DIRECTORY/*' for all Git repositories in it; may be repeated",
  ),
  top: Flag.Int("top").pipe(
    Flag.withAlias("n"),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Override the maximum result count; values are clamped to 1-100"),
    Flag.optional,
  ),
  contextLines: Flag.Int("context-lines").pipe(
    Flag.withSchema(NonNegativeIntSchema),
    Flag.withMetavar("LINES"),
    Flag.withDescription("Source lines to include before and after each result"),
    Flag.optional,
  ),
  ignorePath: Flag.String("ignore-path").pipe(
    Flag.withMetavar("PATTERN"),
    Flag.withDescription("Exclude a gitignore-style path pattern; may be repeated"),
    Flag.atLeast(0),
  ),
  onlyPath: onlyPathFlag(
    "Refresh and search only files that match a gitignore-style pattern such as *.md; may be repeated",
  ),
  maxCharacters: Flag.Int("max-characters").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Maximum characters across the complete response"),
    Flag.optional,
  ),
  groupByFile: Flag.Boolean("group").pipe(
    Flag.withDefault(true),
    Flag.withDescription(
      "Return each file once with its best chunk and list further matches as line ranges (default: enabled; disable with --no-group)",
    ),
  ),
  noContent: Flag.Boolean("content").pipe(
    Flag.withDefault(true),
    Flag.map((content) => !content),
    Flag.withDescription(
      "Include source text in results (default: enabled; disable with --no-content)",
    ),
  ),
  profile: Flag.Literals("profile", PRODUCTION_PROFILE_NAMES).pipe(
    Flag.withAlias("p"),
    Flag.withMetavar("PROFILE"),
    Flag.withDescription("Retrieval profile (runtime default: compatibility)"),
    Flag.optional,
  ),
} satisfies Record<QueryOptionName | "root", unknown>

/** CLI flags accepted by `pix run`. */
export const queryAliasRunFlags = {
  ...queryAliasFlags,
  root: rootFlag(
    "Search this directory or named project instead of the saved ones; quote 'DIRECTORY/*' for all Git repositories in it; repeat it to search several together",
  ),
  groupByFile: Flag.Boolean("group").pipe(
    Flag.optional,
    Flag.withDescription("Override whether each file is returned once; disable with --no-group"),
  ),
  noContent: Flag.Boolean("content").pipe(
    Flag.optional,
    Flag.map(Option.map((content) => !content)),
    Flag.withDescription("Override whether results include source text; disable with --no-content"),
  ),
  copy: Flag.Boolean("copy").pipe(
    Flag.withDefault(false),
    Flag.withAlias("c"),
    Flag.withDescription("Copy all returned results to the system clipboard"),
  ),
}

/** CLI config accepted by `pix query`. */
export const queryCommandConfig = {
  query: Argument.String("query").pipe(
    Argument.withSchema(NonEmptyTextSchema),
    Argument.withMetavar("QUERY"),
    Argument.withDescription("Concept, behavior, file, or symbol to locate"),
  ),
  ...queryAliasRunFlags,
  top: queryAliasRunFlags.top.pipe(
    Flag.withDescription(
      `Maximum result count; values are clamped to 1-100 (default: ${QUERY_DEFAULTS.top})`,
    ),
  ),
  contextLines: queryAliasRunFlags.contextLines.pipe(
    Flag.withDescription(
      `Source lines before and after each result (default: ${QUERY_DEFAULTS.contextLines})`,
    ),
  ),
  groupByFile: queryAliasRunFlags.groupByFile.pipe(
    Flag.withDescription(
      "Return each file once with its best chunk and list further matches as line ranges (default: enabled; disable with --no-group)",
    ),
  ),
  noContent: queryAliasRunFlags.noContent.pipe(
    Flag.withDescription(
      "Include source text in results (default: enabled; disable with --no-content)",
    ),
  ),
}

/** Parsed query flags. Only commands that override saved options leave the booleans optional. */
interface QueryFlagValues {
  readonly root: readonly string[]
  readonly top: Option.Option<number>
  readonly contextLines: Option.Option<number>
  readonly ignorePath: readonly string[]
  readonly onlyPath: readonly string[]
  readonly maxCharacters: Option.Option<number>
  readonly groupByFile: boolean | Option.Option<boolean>
  readonly noContent: boolean | Option.Option<boolean>
  readonly profile: Option.Option<ProductionProfileName>
}

const booleanValue = (value: boolean | Option.Option<boolean>) =>
  typeof value === "boolean" ? value : Option.getOrUndefined(value)

/** Map parsed query flags to the options of a request. */
export const flagsToOptions = (flags: QueryFlagValues): SavedQueryOptions => ({
  roots: flags.root,
  top: Option.getOrUndefined(flags.top),
  contextLines: Option.getOrUndefined(flags.contextLines),
  ignorePath: flags.ignorePath,
  onlyPath: flags.onlyPath,
  maxCharacters: Option.getOrUndefined(flags.maxCharacters),
  groupByFile: booleanValue(flags.groupByFile),
  noContent: booleanValue(flags.noContent),
  profile: Option.getOrUndefined(flags.profile),
})
