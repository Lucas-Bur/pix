import { Schema } from "effect"

/** Project that was indexed on this machine. */
export const RegisteredProjectSchema = Schema.Struct({
  /** Absolute path of the directory that contains `.pix`. */
  root: Schema.String,
  /** Name for `--project`. The directory name unless the user chose another one. */
  name: Schema.String,
  /** Git directory shared by all checkouts of the repository, or null without Git. */
  repository: Schema.NullOr(Schema.String),
  /** Whether the project is in a linked worktree instead of the main checkout. */
  worktree: Schema.Boolean,
})

/** Project that was indexed on this machine. */
export type RegisteredProject = typeof RegisteredProjectSchema.Type

/**
 * Projects a name can mean. Worktrees often have the same directory name as their main checkout, so
 * a single main checkout wins over them.
 */
export const findProjects = (
  projects: readonly RegisteredProject[],
  name: string,
): readonly RegisteredProject[] => {
  const matches = projects.filter((project) => project.name === name)
  const main = matches.filter((project) => !project.worktree)
  return main.length === 1 ? main : matches
}
