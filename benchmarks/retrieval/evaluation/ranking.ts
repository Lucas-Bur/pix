import { DEFAULT_CONFIG } from "../../../src/domain/config.js"
import type { RankedChunk } from "../../../src/domain/ports.js"
import {
  CHANNEL_NAMES,
  type ChannelName,
  type ChannelRankings,
  type ChannelWeights,
  type FileRankings,
  PRODUCTION_ROUTER_CONFIG,
} from "../../../src/domain/retrieval.js"
import { rankBm25 } from "../../../src/lib/retrieval/bm25.js"
import { rankCamelCase } from "../../../src/lib/retrieval/camelcase.js"
import {
  buildRoutingEvidence,
  type QueryTermCoverage,
  routeWithEvidence,
} from "../../../src/lib/retrieval/evidence-router.js"
import { fuseRankings } from "../../../src/lib/retrieval/fusion.js"
import { rankIdentity } from "../../../src/lib/retrieval/identity.js"
import { rankImportNames } from "../../../src/lib/retrieval/import-names.js"
import { applyPathWeights } from "../../../src/lib/retrieval/path-weights.js"
import { routeAndFuse } from "../../../src/lib/retrieval/route-and-fuse.js"
import type { PreparedCorpus } from "../corpus/prepare.js"
import { HISTORICAL_RRF_BASELINE_CONFIG } from "./baseline.js"
import type { RetrievalVariant } from "./types.js"

/** Rankings produced by the lexical channels before dense search is delegated to SQLite. */
export type LexicalChannelRankings = Pick<ChannelRankings, "identity" | "camelcase" | "bm25">

/** All retrieval configurations emitted by the local quality benchmark. */
export const RETRIEVAL_VARIANTS: readonly RetrievalVariant[] = [
  "identity",
  "camelcase",
  "bm25",
  "dense",
  "sparse",
  "identifiers",
  "identity+bm25",
  "identity+dense",
  "camelcase+bm25",
  "camelcase+dense",
  "bm25+dense",
  "identifiers+sparse",
  "bm25+sparse",
  "dense+sparse",
  "rrf-equal",
  "rrf",
  "rrf-no-sparse",
  "rrf-no-identity",
  "rrf-no-camelcase",
  "rrf-no-bm25",
  "rrf-no-dense",
  "production",
  "grep",
]

/** Single channels and the RRF combinations that the benchmark fuses itself. */
type DiagnosticVariant = Exclude<RetrievalVariant, "production" | "grep">

const channelsForVariant = (variant: DiagnosticVariant): readonly ChannelName[] => {
  switch (variant) {
    case "identity":
    case "camelcase":
    case "bm25":
    case "dense":
    case "sparse":
      return [variant]
    case "identifiers":
      return ["identity", "camelcase"]
    case "identity+bm25":
      return ["identity", "bm25"]
    case "identity+dense":
      return ["identity", "dense"]
    case "camelcase+bm25":
      return ["camelcase", "bm25"]
    case "camelcase+dense":
      return ["camelcase", "dense"]
    case "bm25+dense":
      return ["bm25", "dense"]
    case "identifiers+sparse":
      return ["identity", "camelcase", "sparse"]
    case "bm25+sparse":
      return ["bm25", "sparse"]
    case "dense+sparse":
      return ["dense", "sparse"]
    case "rrf-no-sparse": // Equal-weight five-channel control with Sparse removed.
      return ["identity", "camelcase", "bm25", "dense"]
    case "rrf-no-identity":
      return ["camelcase", "bm25", "dense"]
    case "rrf-no-camelcase":
      return ["identity", "bm25", "dense"]
    case "rrf-no-bm25":
      return ["identity", "camelcase", "dense"]
    case "rrf-no-dense":
      return ["identity", "camelcase", "bm25"]
    case "rrf-equal":
    case "rrf":
      return [...CHANNEL_NAMES]
  }
}

/** Execute the lexical retrieval channels once for a query. */
export const rankLexicalChannels = (
  query: string,
  corpus: Pick<PreparedCorpus, "bm25Index" | "identifierIndex">,
): LexicalChannelRankings => ({
  identity: rankIdentity(query, corpus.identifierIndex),
  camelcase: rankCamelCase(query, corpus.identifierIndex),
  bm25: rankBm25(query, corpus.bm25Index),
})

/** Rank the files of a corpus once for a query. */
export const rankFiles = (
  query: string,
  corpus: Pick<PreparedCorpus, "importNames">,
): FileRankings => ({ importNames: rankImportNames(query, corpus.importNames) })

/** Fuse precomputed rankings and apply the default path weights the way a product query does. */
export const fuseProduction = (
  query: string,
  rankings: ChannelRankings,
  fileRankings: FileRankings,
  termCoverage: QueryTermCoverage,
  chunks: PreparedCorpus["chunks"],
): readonly RankedChunk[] =>
  applyPathWeights(
    routeAndFuse(
      rankings,
      buildRoutingEvidence(query, rankings, termCoverage),
      PRODUCTION_ROUTER_CONFIG,
      { rankings: fileRankings, fileOf: (chunkIndex) => chunks[chunkIndex]?.file },
    ).map((ranked) => ({ ...ranked, file: chunks[ranked.chunkIndex]!.file })),
    DEFAULT_CONFIG.pathWeights,
  )

/** Fuse precomputed channel rankings with equal weights or the historical RRF routing. */
export const fuseVariant = (
  variant: DiagnosticVariant,
  query: string,
  lists: ChannelRankings,
): readonly RankedChunk[] => {
  const selected = channelsForVariant(variant)
  if (selected.length === 1) return lists[selected[0]]

  const selectedRankings: ChannelRankings = {
    identity: selected.includes("identity") ? lists.identity : [],
    camelcase: selected.includes("camelcase") ? lists.camelcase : [],
    bm25: selected.includes("bm25") ? lists.bm25 : [],
    dense: selected.includes("dense") ? lists.dense : [],
    sparse: selected.includes("sparse") ? lists.sparse : [],
  }
  const weights: ChannelWeights =
    variant === "rrf"
      ? routeWithEvidence(
          buildRoutingEvidence(query, selectedRankings),
          HISTORICAL_RRF_BASELINE_CONFIG,
        )
      : { identity: 1, camelcase: 1, bm25: 1, dense: 1, sparse: 1 }
  return fuseRankings(
    variant === "rrf" ? HISTORICAL_RRF_BASELINE_CONFIG.fusion : "rrf",
    selectedRankings,
    weights,
    HISTORICAL_RRF_BASELINE_CONFIG.candidateDepth,
  )
}
