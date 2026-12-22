import { Schema } from "effect"

/**
 * Rewrites a BERT masked-language-model checkpoint as a GGUF file whose per-token output already
 * went through the prediction head. llama.cpp drops that head, but its last non-linear step fits
 * into one more BERT layer without changing a single weight:
 *
 * - The last encoder layer keeps its LayerNorm but loses gain and bias. The extra layer has no
 *   attention, so its first LayerNorm sees normalized input and applies exactly that gain and
 *   bias.
 * - Its feed-forward block computes `gelu(Wx + b) - x`. The `-x` cancels the residual connection and
 *   comes from the identity `gelu(x) - gelu(-x) = x`.
 * - Its second LayerNorm is the LayerNorm of the prediction head.
 *
 * The remaining dot product with the token embeddings is left to the caller.
 */

const TensorHeader = Schema.Struct({
  dtype: Schema.Literal("F32"),
  shape: Schema.Array(Schema.Int),
  data_offsets: Schema.Tuple([Schema.Int, Schema.Int]),
})
const SafetensorsHeader = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Union([TensorHeader, Schema.Record(Schema.String, Schema.String)]),
  ),
)

/** Float32 tensor with its row-major shape. */
interface Tensor {
  readonly shape: readonly number[]
  readonly data: Float32Array
}

/** Lookup of checkpoint tensors by name. */
type Checkpoint = (name: string) => Tensor

/** Structure of the BERT encoder inside the checkpoint. */
export interface BertShape {
  readonly layers: number
  readonly heads: number
}

/** Read the Float32 tensors of a safetensors file without copying more than the requested ones. */
export const readSafetensors = (file: Uint8Array<ArrayBuffer>): Checkpoint => {
  const headerLength = Number(new DataView(file.buffer, file.byteOffset).getBigUint64(0, true))
  const header = Schema.decodeUnknownSync(SafetensorsHeader)(
    new TextDecoder().decode(file.subarray(8, 8 + headerLength)),
  )
  const dataStart = file.byteOffset + 8 + headerLength
  return (name) => {
    const entry = header[name]
    if (entry === undefined || !("data_offsets" in entry) || typeof entry.data_offsets === "string")
      throw new Error(`Checkpoint has no tensor "${name}"`)
    const { shape, data_offsets } = Schema.decodeUnknownSync(TensorHeader)(entry)
    const [start, end] = data_offsets
    return { shape, data: new Float32Array(file.buffer.slice(dataStart + start, dataStart + end)) }
  }
}

const zeros = (...shape: number[]): Tensor => ({
  shape,
  data: new Float32Array(shape.reduce((size, length) => size * length, 1)),
})

const foldedLayer = (checkpoint: Checkpoint, layer: number, width: number, hidden: number) => {
  if (hidden < 3 * width) throw new Error("The feed-forward block is too narrow for the fold")
  const head = "cls.predictions.transform"
  const dense = checkpoint(`${head}.dense.weight`)
  const up = zeros(hidden, width)
  const upBias = zeros(hidden)
  const down = zeros(width, hidden)
  up.data.set(dense.data)
  upBias.data.set(checkpoint(`${head}.dense.bias`).data)
  for (let index = 0; index < width; index++) {
    up.data[(width + index) * width + index] = 1
    up.data[(2 * width + index) * width + index] = -1
    down.data[index * hidden + index] = 1
    down.data[index * hidden + width + index] = -1
    down.data[index * hidden + 2 * width + index] = 1
  }
  const previousNorm = `bert.encoder.layer.${layer - 1}.output.LayerNorm`
  const name = `blk.${layer}`
  return [
    ...["attn_q", "attn_k", "attn_v", "attn_output"].flatMap((part): [string, Tensor][] => [
      [`${name}.${part}.weight`, zeros(width, width)],
      [`${name}.${part}.bias`, zeros(width)],
    ]),
    [`${name}.attn_output_norm.weight`, checkpoint(`${previousNorm}.weight`)],
    [`${name}.attn_output_norm.bias`, checkpoint(`${previousNorm}.bias`)],
    [`${name}.ffn_up.weight`, up],
    [`${name}.ffn_up.bias`, upBias],
    [`${name}.ffn_down.weight`, down],
    [`${name}.ffn_down.bias`, zeros(width)],
    [`${name}.layer_output_norm.weight`, checkpoint(`${head}.LayerNorm.weight`)],
    [`${name}.layer_output_norm.bias`, checkpoint(`${head}.LayerNorm.bias`)],
  ] satisfies [string, Tensor][]
}

const LAYER_TENSORS = {
  attn_q: "attention.self.query",
  attn_k: "attention.self.key",
  attn_v: "attention.self.value",
  attn_output: "attention.output.dense",
  attn_output_norm: "attention.output.LayerNorm",
  ffn_up: "intermediate.dense",
  ffn_down: "output.dense",
  layer_output_norm: "output.LayerNorm",
} as const

const encoderLayer = (checkpoint: Checkpoint, layer: number, isLast: boolean) =>
  Object.entries(LAYER_TENSORS).flatMap(([target, source]) =>
    ["weight", "bias"].map((kind): [string, Tensor] => {
      const tensor = checkpoint(`bert.encoder.layer.${layer}.${source}.${kind}`)
      const neutral = isLast && target === "layer_output_norm"
      return [
        `blk.${layer}.${target}.${kind}`,
        neutral ? { ...tensor, data: tensor.data.fill(kind === "weight" ? 1 : 0) } : tensor,
      ]
    }),
  )

const ALIGNMENT = 32
const align = (size: number): number => Math.ceil(size / ALIGNMENT) * ALIGNMENT

/** Little-endian GGUF primitives. The numeric value tags are defined by the GGUF specification. */
const encodeNumber = (bytes: 4 | 8, write: (view: DataView) => void): Uint8Array => {
  const view = new DataView(new ArrayBuffer(bytes))
  write(view)
  return new Uint8Array(view.buffer)
}
const u32 = (value: number) => encodeNumber(4, (view) => view.setUint32(0, value, true))
const u64 = (value: number) => encodeNumber(8, (view) => view.setBigUint64(0, BigInt(value), true))
const f32 = (value: number) => encodeNumber(4, (view) => view.setFloat32(0, value, true))
const text = (value: string) => {
  const bytes = new TextEncoder().encode(value)
  return Buffer.concat([u64(bytes.length), bytes])
}
const metadata = {
  uint32: (key: string, value: number) => Buffer.concat([text(key), u32(4), u32(value)]),
  float32: (key: string, value: number) => Buffer.concat([text(key), u32(6), f32(value)]),
  bool: (key: string, value: boolean) =>
    Buffer.concat([text(key), u32(7), Uint8Array.of(value ? 1 : 0)]),
  string: (key: string, value: string) => Buffer.concat([text(key), u32(8), text(value)]),
  strings: (key: string, values: readonly string[]) =>
    Buffer.concat([text(key), u32(9), u32(8), u64(values.length), ...values.map(text)]),
}

const writeGguf = (
  entries: readonly Uint8Array[],
  tensors: readonly (readonly [string, Tensor])[],
): Uint8Array => {
  const F32_TENSOR = 0
  let offset = 0
  const infos = tensors.map(([name, { shape, data }]) => {
    const info = Buffer.concat([
      text(name),
      u32(shape.length),
      ...[...shape].reverse().map(u64),
      u32(F32_TENSOR),
      u64(offset),
    ])
    offset += align(data.byteLength)
    return info
  })
  const header = Buffer.concat([
    new TextEncoder().encode("GGUF"),
    u32(3),
    u64(tensors.length),
    u64(entries.length),
    ...entries,
    ...infos,
  ])
  const start = align(header.length)
  const file = new Uint8Array(start + offset)
  file.set(header)
  let position = start
  for (const [, { data }] of tensors) {
    file.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), position)
    position += align(data.byteLength)
  }
  return file
}

/**
 * Convert the checkpoint. The file carries no vocabulary because pix tokenizes itself and sends
 * token IDs.
 */
export const maskedLanguageModelToGguf = (
  checkpoint: Checkpoint,
  { layers, heads }: BertShape,
): Uint8Array => {
  const embeddings = checkpoint("bert.embeddings.word_embeddings.weight")
  const positions = checkpoint("bert.embeddings.position_embeddings.weight")
  const [vocabulary = 0, width = 0] = embeddings.shape
  const [hidden = 0] = checkpoint("bert.encoder.layer.0.intermediate.dense.weight").shape
  return writeGguf(
    [
      metadata.string("general.architecture", "bert"),
      metadata.uint32("bert.block_count", layers + 1),
      metadata.uint32("bert.context_length", positions.shape[0] ?? 0),
      metadata.uint32("bert.embedding_length", width),
      metadata.uint32("bert.feed_forward_length", hidden),
      metadata.uint32("bert.attention.head_count", heads),
      metadata.float32("bert.attention.layer_norm_epsilon", 1e-12),
      metadata.bool("bert.attention.causal", false),
      metadata.string("tokenizer.ggml.model", "bert"),
      metadata.strings(
        "tokenizer.ggml.tokens",
        Array.from({ length: vocabulary }, (_, token) => `#${token}`),
      ),
      metadata.uint32("tokenizer.ggml.token_type_count", 2),
    ],
    [
      ["token_embd.weight", embeddings],
      ["position_embd.weight", positions],
      ["token_types.weight", checkpoint("bert.embeddings.token_type_embeddings.weight")],
      ["token_embd_norm.weight", checkpoint("bert.embeddings.LayerNorm.weight")],
      ["token_embd_norm.bias", checkpoint("bert.embeddings.LayerNorm.bias")],
      ...Array.from({ length: layers }, (_, layer) =>
        encoderLayer(checkpoint, layer, layer === layers - 1),
      ).flat(),
      ...foldedLayer(checkpoint, layers, width, hidden),
    ],
  )
}
