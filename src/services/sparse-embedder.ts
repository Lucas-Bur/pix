import { createHash } from "node:crypto"
import { mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import { AutoConfig, AutoModelForMaskedLM, AutoTokenizer, env } from "@huggingface/transformers"
import { Cause, Effect, Layer, Ref, Schema } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import type { ChannelDevice, DeviceType } from "../domain/device.js"
import { InferenceError, ModelLoadError, TokenLimitError } from "../domain/errors.js"
import { SPARSE_MODEL_REGISTRY } from "../domain/models.js"
import {
  ConfigStore,
  SparseEmbedder,
  type BoundSparseEmbedder,
  type SparseDeviceConfig,
} from "../domain/ports.js"
import type { EmbeddingLimits } from "../domain/ports.js"
import {
  type SparseContract,
  type SparseQuery,
  type SparseTerm,
  type SparseVector,
} from "../domain/sparse.js"
import { modelDirectory } from "../lib/model-directory.js"
import { ensurePinnedFile, verifyFile } from "../lib/pinned-file.js"
import { makeRestartable } from "../lib/restartable.js"
import { buildSparseQueryTokenIds, poolSparseLogits } from "../lib/sparse/encoding.js"
import { ConfigStoreLive } from "./config-store.js"
import { loadFirstAvailableDevice } from "./device-detect.js"

const DOCUMENT_MODULE = "document_0_MLMTransformer"
const DOCUMENT_ONNX_MODULE = `${DOCUMENT_MODULE}/onnx`
const IDF_DOWNLOAD_TIMEOUT_MS = 60_000
const IdfJsonSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

/** Loaded tokenizer type inferred from Transformers.js. */
type SparseTokenizer = Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>

/** Loaded masked-language-model type inferred from Transformers.js. */
type SparseDocumentModel = Awaited<ReturnType<typeof AutoModelForMaskedLM.from_pretrained>>

/** Loaded document encoder for texts whose token count was already checked. */
type DocumentEncoder = (
  texts: readonly string[],
) => Effect.Effect<readonly SparseVector[], InferenceError>

/** Tokenizer resources shared by document and query encoding. */
interface QueryRuntime {
  readonly tokenizer: SparseTokenizer
  readonly specialTokenIds: ReadonlySet<number>
}

const asModelLoadError = (model: string, message: string) => (cause: unknown) => {
  // Effect.tryPromise wraps what was thrown.
  const thrown = Cause.isUnknownError(cause) ? cause.cause : cause
  return new ModelLoadError({
    message: thrown instanceof Error ? `${message}: ${thrown.message}` : message,
    model,
    cause: thrown,
  })
}

const encodeModelPath = (model: string): string =>
  model
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/")

const loadQueryRuntime = (
  model: string,
  revision: string,
): Effect.Effect<QueryRuntime, ModelLoadError> =>
  Effect.tryPromise(() => AutoTokenizer.from_pretrained(model, { revision })).pipe(
    Effect.map((tokenizer) => ({
      tokenizer,
      specialTokenIds: new Set(tokenizer.all_special_ids),
    })),
    Effect.mapError(asModelLoadError(model, `Failed to load sparse tokenizer "${model}"`)),
  )

const loadIdf = (
  model: string,
  revision: string,
  expectedHash: string,
  { tokenizer, specialTokenIds }: QueryRuntime,
): Effect.Effect<readonly SparseTerm[], ModelLoadError> =>
  Effect.gen(function* () {
    const json = yield* Effect.tryPromise(async (signal) => {
      const directory = modelDirectory()
      const cacheKey = createHash("sha256").update(expectedHash).digest("hex")
      const file = join(directory, `idf-${cacheKey}.json`)
      await mkdir(directory, { recursive: true })
      // A damaged file would give wrong weights without an error, so it is downloaded again.
      await verifyFile(file, expectedHash, signal).catch(() => rm(file, { force: true }))
      await ensurePinnedFile(
        file,
        `https://huggingface.co/${encodeModelPath(model)}/resolve/${encodeURIComponent(revision)}/idf.json`,
        expectedHash,
        AbortSignal.any([signal, AbortSignal.timeout(IDF_DOWNLOAD_TIMEOUT_MS)]),
      )
      return readFile(file, "utf8")
    })
    const parsed = yield* Schema.decodeUnknownEffect(IdfJsonSchema)(json)
    const weights: SparseTerm[] = []
    for (const [token, tokenId] of tokenizer.get_vocab()) {
      const weight = Reflect.get(parsed, token)
      if (
        typeof weight === "number" &&
        Number.isFinite(weight) &&
        weight > 0 &&
        !specialTokenIds.has(tokenId)
      ) {
        weights.push({ tokenId, weight })
      }
    }
    return weights.sort((left, right) => left.tokenId - right.tokenId)
  }).pipe(Effect.mapError(asModelLoadError(model, `Failed to load sparse IDF from "${model}"`)))

const loadDocumentModel = (
  model: string,
  revision: string,
  configModel: string,
  configRevision: string,
  device: DeviceType,
): Effect.Effect<SparseDocumentModel, ModelLoadError> =>
  Effect.tryPromise(() =>
    AutoConfig.from_pretrained(configModel, { revision: configRevision }).then((config) =>
      AutoModelForMaskedLM.from_pretrained(model, {
        revision,
        subfolder: DOCUMENT_ONNX_MODULE,
        config,
        device,
        dtype: "fp32",
      }),
    ),
  ).pipe(
    Effect.mapError(asModelLoadError(model, `Failed to load sparse document model "${model}"`)),
  )

const onnxEncoder =
  (model: SparseDocumentModel, { tokenizer, specialTokenIds }: QueryRuntime): DocumentEncoder =>
  (texts) =>
    Effect.tryPromise(() => {
      const inputs = tokenizer([...texts], { padding: true, truncation: false })
      return model.forward(inputs).then((output) => {
        const logits = output.logits
        const [logitsBatchSize, sequenceLength, vocabularySize] = logits.dims
        if (
          logitsBatchSize === undefined ||
          sequenceLength === undefined ||
          vocabularySize === undefined
        ) {
          throw new Error(`Unexpected sparse logits shape: ${logits.dims.join("x")}`)
        }
        if (logits.type !== "float32") {
          throw new Error(`Unexpected sparse logits dtype: ${logits.type}`)
        }
        return poolSparseLogits(
          logits.data as Float32Array,
          [logitsBatchSize, sequenceLength, vocabularySize],
          Array.from(inputs.attention_mask.data, Number),
          specialTokenIds,
        )
      })
    }).pipe(
      Effect.mapError(
        (cause) => new InferenceError({ message: "Sparse document inference failed", cause }),
      ),
    )

const make = Effect.gen(function* () {
  env.cacheDir = modelDirectory()
  const config = yield* (yield* ConfigStore).readConfig.pipe(
    Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
  )
  const sparse = config.sparseEmbedder
  const modelInfo = SPARSE_MODEL_REGISTRY[sparse.model]
  if (modelInfo === undefined) {
    return yield* new ModelLoadError({
      message: `Unknown sparse document model "${sparse.model}"`,
      model: sparse.model,
    })
  }
  const limits: EmbeddingLimits = {
    model: modelInfo.id,
    hardTokenLimit: modelInfo.hardTokenLimit,
    maxInputTokens: modelInfo.maxInputTokens,
  }
  const contract: SparseContract = {
    model: sparse.model,
    modelRevision: sparse.modelRevision,
    tokenizer: sparse.queryModel,
    tokenizerRevision: sparse.queryRevision,
    idfRevision: sparse.queryRevision,
    idfContentHash: sparse.idfContentHash,
  }

  const { get: getQueryRuntime } = yield* makeRestartable(
    loadQueryRuntime(sparse.queryModel, sparse.queryRevision),
  )
  const loadOnnxEncoder = (device: DeviceType) =>
    Effect.gen(function* () {
      const model = yield* loadDocumentModel(
        sparse.model,
        sparse.modelRevision,
        sparse.queryModel,
        sparse.queryRevision,
        device,
      )
      return onnxEncoder(model, yield* getQueryRuntime)
    })
  const loadLlamaEncoder = (useCpu: boolean) =>
    Effect.gen(function* () {
      const { startLlamaSparseEncoder } = yield* Effect.promise(
        () => import("./llama-sparse-encoder.js"),
      )
      const { tokenizer, specialTokenIds } = yield* getQueryRuntime
      const tokenize = (text: string) =>
        Array.from(tokenizer(text, { truncation: false }).input_ids.data, Number)
      return yield* startLlamaSparseEncoder(sparse.model, { tokenize, specialTokenIds }, useCpu)
    })

  const activeDevice = yield* Ref.make<ChannelDevice | undefined>(undefined)
  const loadConfiguredEncoder = Effect.gen(function* () {
    if (modelInfo.runtime === "llama.cpp") return yield* loadLlamaEncoder(sparse.device === "cpu")
    const { value, ...device } = yield* loadFirstAvailableDevice(
      sparse.model,
      sparse.device,
      loadOnnxEncoder,
    )
    return { encode: value, device }
  })
  const configured = yield* makeRestartable(
    Effect.gen(function* () {
      const { encode, device } = yield* loadConfiguredEncoder
      yield* Ref.set(activeDevice, device)
      return encode
    }),
  )

  const countTokens = (text: string): Effect.Effect<number, ModelLoadError | InferenceError> =>
    Effect.flatMap(getQueryRuntime, ({ tokenizer }) =>
      Effect.try({
        try: () =>
          tokenizer(text, {
            add_special_tokens: true,
            truncation: false,
            return_tensor: false,
          }).input_ids.length,
        catch: (cause) => new InferenceError({ message: "Sparse tokenization failed", cause }),
      }),
    )

  const makeBound = (
    encode: (
      texts: readonly string[],
    ) => Effect.Effect<readonly SparseVector[], ModelLoadError | InferenceError>,
    batchSize: number,
  ): BoundSparseEmbedder => {
    const batch = (
      texts: readonly string[],
    ): Effect.Effect<readonly SparseVector[], ModelLoadError | InferenceError | TokenLimitError> =>
      Effect.gen(function* () {
        if (texts.length === 0) return []
        if (texts.length > batchSize) {
          return yield* new TokenLimitError({
            message: `Sparse batch for "${sparse.model}" has ${texts.length} inputs; the batch limit is ${batchSize}`,
            model: sparse.model,
            actualTokens: texts.length,
            limit: batchSize,
            scope: "batch",
          })
        }
        const counts = yield* Effect.forEach(texts, countTokens)
        const tooLong = counts.find((count) => count > limits.maxInputTokens)
        if (tooLong !== undefined) {
          return yield* new TokenLimitError({
            message: `Sparse input for "${sparse.model}" has ${tooLong} tokens; the maximum is ${limits.maxInputTokens}`,
            model: sparse.model,
            actualTokens: tooLong,
            limit: limits.maxInputTokens,
            scope: "input",
          })
        }
        return yield* encode(texts)
      })

    return { limits, countTokens, batch }
  }

  const encodeConfigured = (texts: readonly string[]) =>
    modelInfo.runtime === "llama.cpp"
      ? configured.use((encode) => encode(texts))
      : Effect.flatMap(configured.get, (encode) => encode(texts))
  // llama-server picks its own device, so every candidate shares the one that already runs.
  const createForDevice = ({
    device,
    batchSize,
  }: SparseDeviceConfig): Effect.Effect<BoundSparseEmbedder, ModelLoadError> =>
    modelInfo.runtime === "llama.cpp"
      ? Effect.as(configured.get, makeBound(encodeConfigured, batchSize))
      : Effect.map(loadOnnxEncoder(device), (encode) => makeBound(encode, batchSize))

  const tokenizeQuery = (
    text: string,
  ): Effect.Effect<SparseQuery, ModelLoadError | InferenceError> =>
    Effect.gen(function* () {
      const runtime = yield* getQueryRuntime
      return yield* Effect.try({
        try: () => {
          const inputs = runtime.tokenizer(text, { truncation: true })
          const tokenIds = buildSparseQueryTokenIds(
            Array.from(inputs.input_ids.data, Number),
            runtime.specialTokenIds,
          )
          return { tokenIds, contract }
        },
        catch: (cause) =>
          new InferenceError({ message: "Sparse query tokenization failed", cause }),
      })
    })

  return {
    contract,
    limits,
    countTokens,
    batch: makeBound(encodeConfigured, sparse.batchSize).batch,
    getDevice: Ref.get(activeDevice),
    createForDevice,
    loadIdf: Effect.flatMap(getQueryRuntime, (runtime) =>
      loadIdf(sparse.queryModel, sparse.queryRevision, sparse.idfContentHash, runtime),
    ),
    tokenizeQuery,
  } as const
})

/** Sparse embedder adapter without its ConfigStore dependency. */
export const SparseEmbedderBase = Layer.effect(SparseEmbedder, make)

/** Transformers.js or llama.cpp adapter for learned sparse document and static-IDF query encoding. */
export const SparseEmbedderLive = Layer.provideMerge(SparseEmbedderBase, ConfigStoreLive)
