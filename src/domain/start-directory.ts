import { Context } from "effect"

/**
 * Directory the user started pix in or selected with `--cwd`, before pix entered the project that
 * contains it. Relative paths in arguments refer to it.
 */
export const StartDirectory = Context.Reference<string>("pix/StartDirectory", {
  defaultValue: () => process.cwd(),
})
