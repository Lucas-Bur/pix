import type { Bm25Index, ChunkMetadata, RankedChunk } from "../../domain/ports.js"
import { lookup } from "./lookup.js"
import { tokenize } from "./tokenize.js"

/** English and German words that say how something is asked and not what is searched. */
const STOP_WORDS: ReadonlySet<string> = new Set(
  `a about after again against all also am an and any are as at be because been before being both but by can could did do
  does doing done each either every few for from further get gets had has have having he her here his how i if in into is
  it its itself just let may me might more most much must my neither no nor not of off on once only or other our out over
  own per same several shall she should since so some still such than that the their them then there these they this
  those through to too under until up us very via was we were what when where which while who whom whose why will with
  within without would you your
  find show give code place located happen happens used using use
  aber als am an auch auf aus bei beim da dann darf das dass daß dem den der des die durch dürfen ein eine einem einen
  einer eines er es für haben hat hatte ich ihr im in ist kann kein keine keiner können man mit muss müssen nach nicht
  noch nur ob oder ohne schon sich sie sind so soll sollen um und unter vom von vor wann war waren warum was welche
  welchem welchen welcher welches wem wen wenn wer werden weshalb wie wieso wir wird wo wurde wurden zu zum zur über`
    .split(/\s+/u)
    .filter((word) => word !== ""),
)

/**
 * Cut off common English endings, so that the forms of a word share a stem: "route", "routes", and
 * "routing" become "rout". The result only has to be the same for the forms, not a real word.
 */
const stem = (word: string): string => {
  if (word.length < 4) return word
  const singular = word
    .replace(/ies$/u, "y")
    .replace(/(?<=[sxz]|ch|sh)es$/u, "")
    .replace(/(?<![sui])s$/u, "")
  const base = singular.replace(/(?:ing|ed)$/u, "")
  const isForm = base !== singular && base.length >= 3 && /[aeiouy]/u.test(base)
  // "running" loses the second n, but "calling" keeps its l.
  const verb = isForm ? base.replace(/([^aeiouls])\1$/u, "$1") : singular
  return verb.length > 3 ? verb.replace(/e$/u, "").replace(/y$/u, "i") : verb
}

const idf = (documents: number, frequency: number): number =>
  Math.log(1 + (documents - frequency + 0.5) / (frequency + 0.5))

/** Different stems of the words that carry the meaning of a query. */
const queryStems = (query: string): readonly string[] => {
  const words = tokenize(query)
  const meaningful = words.filter((word) => !STOP_WORDS.has(word))
  return [...new Set((meaningful.length > 0 ? meaningful : words).map(stem))]
}

/** Chunks that contain a form of each stem. The forms come from the vocabulary of BM25. */
const chunksByStem = (
  stems: readonly string[],
  { chunkTfs }: Bm25Index,
): ReadonlyMap<string, ReadonlySet<number>> => {
  const chunks = new Map(stems.map((word) => [word, new Set<number>()]))
  // Stemming the complete vocabulary would take longer than the search itself.
  const starts = new Set(stems.map((word) => word.slice(0, 3)))
  for (const term of Object.keys(chunkTfs)) {
    if (!starts.has(term.slice(0, 3))) continue
    const found = chunks.get(stem(term))
    if (found) for (const [chunk] of lookup(chunkTfs, term) ?? []) found.add(chunk)
  }
  return chunks
}

/**
 * Rank chunks by how much of the query they contain: the share of its words, weighted by IDF, that
 * are in the text or path of the chunk. Unlike in BM25, many hits of one word do not make up for a
 * missing one. The share is squared, so the last missing words count most.
 */
export const rankCoverage = (
  query: string,
  index: Bm25Index,
  entries: readonly Pick<ChunkMetadata, "index" | "file">[],
): readonly RankedChunk[] => {
  const found = chunksByStem(queryStems(query), index)
  const words = Array.from(found, ([word, chunks]) => ({
    word,
    chunks,
    weight: idf(index.chunkLengths.length, chunks.size),
  }))
  const total = words.reduce((sum, { weight }) => sum + weight, 0)
  const candidates = new Set(words.flatMap(({ chunks }) => [...chunks]))
  const pathStems = new Map<string, ReadonlySet<string>>()
  const ranked: RankedChunk[] = []
  for (const { index: chunkIndex, file } of entries) {
    if (!candidates.has(chunkIndex)) continue
    const path = pathStems.get(file) ?? new Set(tokenize(file).map(stem))
    pathStems.set(file, path)
    const covered = words.reduce(
      (sum, { word, chunks, weight }) =>
        chunks.has(chunkIndex) || path.has(word) ? sum + weight : sum,
      0,
    )
    ranked.push({ chunkIndex, score: (covered / total) ** 2 })
  }
  return ranked.sort((left, right) => right.score - left.score)
}
