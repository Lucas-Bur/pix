import type { IdentifierKind } from "../../domain/identifier.js"

/**
 * Maps C and C++ tree-sitter declaration nodes to language-agnostic identifier kinds. Both grammars
 * share their node names. A variable and the prototype of a function are both a `declaration`, and
 * a member function without a body is a `field_declaration`.
 */
export const cMapKind: Record<string, IdentifierKind> = {
  function_definition: "function",
  preproc_function_def: "function",
  struct_specifier: "type",
  union_specifier: "type",
  enum_specifier: "type",
  type_definition: "type",
  declaration: "value",
  field_declaration: "value",
  enumerator: "value",
  preproc_def: "value",
}

/** C++ adds classes, `using` aliases, and concepts to C. */
export const cppMapKind: Record<string, IdentifierKind> = {
  ...cMapKind,
  class_specifier: "type",
  alias_declaration: "type",
  concept_definition: "type",
}
