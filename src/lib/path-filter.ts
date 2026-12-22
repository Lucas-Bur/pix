import ignore from "ignore"

/** Test paths against gitignore-style patterns. Returns nothing when there are no patterns. */
export const pathMatcher = (
  patterns: readonly string[] = [],
): ((path: string) => boolean) | undefined => {
  if (patterns.length === 0) return undefined
  const matcher = ignore().add([...patterns])
  return (path) => matcher.ignores(path)
}
