import type { ExcludedRepositories } from "../../domain/repositories.js"

const MAX_NAMES = 5

/** One line per directory whose repositories were left out. */
export const formatExcludedRepositories = (
  excluded: readonly ExcludedRepositories[],
): readonly string[] =>
  excluded.map(({ directory, names }) => {
    const more = names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : ""
    return `Not included, because Git ignores them: ${names.slice(0, MAX_NAMES).join(", ")}${more} in ${directory}. Search them with --root`
  })
