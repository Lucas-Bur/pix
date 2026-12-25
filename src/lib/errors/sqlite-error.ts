import { isSqlError } from "effect/sql/SqlError"

/** Whether another process holds the lock of a database. */
export const isLocked = (error: unknown): boolean =>
  isSqlError(error) && error.reason._tag === "LockTimeoutError"

/** SQLite result codes 11 (`SQLITE_CORRUPT`) and 26 (`SQLITE_NOTADB`). */
export const isDamaged = (error: unknown): boolean =>
  isSqlError(error) && /not a database|malformed/u.test(String(error.reason.cause))
