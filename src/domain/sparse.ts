/**
 * Document encoder. It shares tokenizer and query IDF with {@link SPARSE_QUERY_MODEL} and weighs
 * only the tokens that occur in the document.
 */
export const SPARSE_DOCUMENT_MODEL =
  "opensearch-project/opensearch-neural-sparse-encoding-doc-v2-mini"

/** Pinned checkpoint revision of {@link SPARSE_DOCUMENT_MODEL}. */
export const SPARSE_DOCUMENT_REVISION = "4af867a426867dfdd744097531046f4289a32fdd"

/** Token limit of {@link SPARSE_DOCUMENT_MODEL}, including special tokens. */
export const SPARSE_MAX_INPUT_TOKENS = 512

/** Tokenizer and static query-IDF source paired with the document encoder. */
const SPARSE_QUERY_MODEL = "opensearch-project/opensearch-neural-sparse-encoding-doc-v3-distill"

/** Pinned tokenizer and IDF revision paired with the document encoder. */
const SPARSE_QUERY_REVISION = "babf71f3c48695e2e53a978208e8aba48335e3c0"

/** One non-zero dimension in a learned sparse vector. */
export interface SparseTerm {
  readonly tokenId: number
  readonly weight: number
}

/** Variable-length sparse vector sorted by token ID. */
export interface SparseVector {
  readonly terms: readonly SparseTerm[]
}

/** Complete versioned contract required to reuse persisted sparse vectors safely. */
export interface SparseContract {
  readonly model: string
  readonly modelRevision: string
  readonly tokenizer: string
  readonly tokenizerRevision: string
  readonly idfRevision: string
  readonly idfContentHash: string
}

/** Contract of the pinned models that pix uses. A change rebuilds the Sparse vectors. */
export const SPARSE_CONTRACT: SparseContract = {
  model: SPARSE_DOCUMENT_MODEL,
  modelRevision: SPARSE_DOCUMENT_REVISION,
  tokenizer: SPARSE_QUERY_MODEL,
  tokenizerRevision: SPARSE_QUERY_REVISION,
  idfRevision: SPARSE_QUERY_REVISION,
  idfContentHash: "da23a1c0b9252776cc8c6d70fd14723e218f484d489cd9027ac6e4065d5b9edd",
}

/** Tokenized sparse query together with the contract used by SQLite's static IDF lookup. */
export interface SparseQuery {
  readonly tokenIds: readonly number[]
  readonly contract: SparseContract
}

/** Compare two persisted sparse contracts field by field. */
export const sparseContractsEqual = (left: SparseContract, right: SparseContract): boolean =>
  left.model === right.model &&
  left.modelRevision === right.modelRevision &&
  left.tokenizer === right.tokenizer &&
  left.tokenizerRevision === right.tokenizerRevision &&
  left.idfRevision === right.idfRevision &&
  left.idfContentHash === right.idfContentHash
