import ignore from "ignore"

/**
 * Test paths against gitignore-style patterns. Returns nothing when there are no patterns. Case
 * only counts with `caseSensitive`.
 */
export const pathMatcher = (
  patterns: readonly string[] = [],
  { caseSensitive = false }: { readonly caseSensitive?: boolean } = {},
): ((path: string) => boolean) | undefined => {
  if (patterns.length === 0) return undefined
  const matcher = ignore({ ignoreCase: !caseSensitive }).add([...patterns])
  return (path) => matcher.ignores(path)
}

/**
 * Limit gitignore-style patterns to one directory, as if its own `.gitignore` contained them.
 * Without patterns, everything in the directory matches.
 */
export const withinDirectory = (
  directory: string,
  patterns: readonly string[],
): readonly string[] => {
  if (directory === "") return patterns
  const base = `/${directory.replace(/[\\*?[\]]/gu, "\\$&")}`
  if (patterns.length === 0) return [`${base}/`]
  return patterns.map((pattern) => {
    const negation = pattern.startsWith("!") ? "!" : ""
    const path = pattern.slice(negation.length)
    // A slash before the end ties a pattern to the directory of its file.
    const isAnchored = path.slice(0, -1).includes("/")
    return `${negation}${base}/${isAnchored ? path.replace(/^\//u, "") : `**/${path}`}`
  })
}
