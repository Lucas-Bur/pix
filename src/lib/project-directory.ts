import { homedir } from "node:os"
import { parse } from "node:path"

/**
 * The home directory and the root of a drive hold much more than one project. Some MCP hosts start
 * their servers there, so pix must not index or write to them on its own.
 */
export const isTooBroad = (directory: string): boolean =>
  directory === homedir() || directory === parse(directory).root
