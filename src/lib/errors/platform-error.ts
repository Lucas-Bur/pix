/** Match both Effect's tagged platform reason and a legacy scalar reason. */
export const isPlatformReason = (cause: unknown, reason: string): boolean => {
  if (typeof cause !== "object" || cause === null || !("reason" in cause)) return false
  const value = cause.reason
  return typeof value === "object" && value !== null && "_tag" in value
    ? value._tag === reason
    : String(value) === reason
}
