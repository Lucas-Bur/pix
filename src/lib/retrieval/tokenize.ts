/**
 * Split text into lowercase words. Letters and digits of all scripts count, so "prüfen" is one
 * word.
 */
export const tokenize = (text: string): string[] =>
  text
    .normalize("NFC")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((t) => t.length > 0)
