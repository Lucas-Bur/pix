import { Schema } from "effect"

/** Git repositories next to each other that the Git rules of the project around them exclude. */
export const ExcludedRepositoriesSchema = Schema.Struct({
  directory: Schema.String.pipe(
    Schema.annotate({ description: "Absolute path of the directory that contains them." }),
  ),
  names: Schema.Array(Schema.String),
})

/** Git repositories next to each other that the Git rules of the project around them exclude. */
export type ExcludedRepositories = typeof ExcludedRepositoriesSchema.Type
