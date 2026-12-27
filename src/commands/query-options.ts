import { Option } from "effect"
import { Argument, Flag, type Command } from "effect/cli"

import { NonNegativeIntSchema, PositiveIntSchema } from "../domain/numeric.js"
import { QUERY_DEFAULTS, type QueryOptionsSchema, type SavedQueryOptions } from "../domain/query.js"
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

/** Leave out matching files. */
export const ignorePathFlag = Flag.String("ignore-path").pipe(
  Flag.withMetavar("PATTERN"),
  Flag.withDescription("Leave out files that match a gitignore-style pattern; may be repeated"),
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

/** Query flags that may be saved in an alias. */
export const queryAliasFlags = {
  root: rootFlag(
    "Save this project to search: a directory relative to the project, a name, or 'DIRECTORY/*' for all Git repositories in it; may be repeated",
  ),
  top: Flag.Int("top").pipe(
    Flag.withAlias("n"),
    Flag.withMetavar("COUNT"),
    Flag.withDescription(
      `Maximum number of files, or of chunks with --no-group; clamped to 1-100 (default: ${QUERY_DEFAULTS.top})`,
    ),
    Flag.optional,
  ),
  contextLines: Flag.Int("context-lines").pipe(
    Flag.withSchema(NonNegativeIntSchema),
    Flag.withMetavar("LINES"),
    Flag.withDescription(
      `Source lines to add before and after each result (default: ${QUERY_DEFAULTS.contextLines})`,
    ),
    Flag.optional,
  ),
  ignorePath: ignorePathFlag,
  onlyPath: onlyPathFlag(
    "Refresh and search only files that match a gitignore-style pattern such as *.md; may be repeated",
  ),
  maxCharacters: Flag.Int("max-characters").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription(
      "Maximum characters of all results together, the rest is left out (default: no limit); has no effect with --no-content",
    ),
    Flag.optional,
  ),
  groupByFile: Flag.Boolean("group").pipe(
    Flag.optional,
    Flag.withDescription(
      "Return each file once with its best chunk and list further matches as line ranges (default: enabled; disable with --no-group)",
    ),
  ),
  noContent: Flag.Boolean("content").pipe(
    Flag.optional,
    Flag.map(Option.map((content) => !content)),
    Flag.withDescription(
      "Include source text in results (default: enabled; disable with --no-content)",
    ),
  ),
} satisfies Record<QueryOptionName | "root", unknown>

/** CLI config accepted by `pix query`. */
export const queryCommandConfig = {
  query: Argument.String("query").pipe(
    Argument.withSchema(NonEmptyTextSchema),
    Argument.withMetavar("QUERY"),
    Argument.withDescription(
      "What to find: a question, keywords as they may appear in the code, and a guessed name in one text; may be left out if the alias has a saved text",
    ),
    Argument.optional,
  ),
  alias: Flag.String("alias").pipe(
    Flag.withAlias("a"),
    Flag.withMetavar("NAME"),
    Flag.withDescription("Use the options saved in this alias, see pix alias list"),
    Flag.optional,
  ),
  ...queryAliasFlags,
  root: rootFlag(
    "Search this directory or named project instead of the saved ones; quote 'DIRECTORY/*' for all Git repositories in it; repeat it to search several together",
  ),
  copy: Flag.Boolean("copy").pipe(
    Flag.withDefault(false),
    Flag.withAlias("c"),
    Flag.withDescription("Also copy the results to the clipboard"),
  ),
}

/** Map parsed query flags to the options of a request. */
export const flagsToOptions = ({
  root,
  ignorePath,
  onlyPath,
  ...flags
}: Command.Command.Config.Infer<typeof queryAliasFlags>): SavedQueryOptions => ({
  roots: root,
  ignorePath,
  onlyPath,
  top: Option.getOrUndefined(flags.top),
  contextLines: Option.getOrUndefined(flags.contextLines),
  maxCharacters: Option.getOrUndefined(flags.maxCharacters),
  groupByFile: Option.getOrUndefined(flags.groupByFile),
  noContent: Option.getOrUndefined(flags.noContent),
})
