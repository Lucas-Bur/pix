/**
 * Value of a word in an index that came from JSON. A plain read would find members of
 * `Object.prototype` for words such as "constructor".
 */
export const lookup = <T>(index: Readonly<Record<string, T>>, word: string): T | undefined =>
  Object.hasOwn(index, word) ? index[word] : undefined
