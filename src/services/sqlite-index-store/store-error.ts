import { StoreError } from "../../domain/errors.js"

/** Wrap any failure in a StoreError that names the step that failed. */
export const asStoreError = (message: string) => (cause: unknown) =>
  new StoreError({ message, cause })
