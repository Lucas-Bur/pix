import { pathToFileURL } from "node:url"

/**
 * SQLite address of a file that nobody changes. SQLite creates no files next to such a database. It
 * rejects a host, so the server of a Windows network path becomes a part of the path.
 */
export const immutableAddress = (file: string, windows = process.platform === "win32"): string => {
  const { host, pathname } = pathToFileURL(file, { windows })
  return `file://${host && `//${host}`}${pathname}?immutable=1`
}
