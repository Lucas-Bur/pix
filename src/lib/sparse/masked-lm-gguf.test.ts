import { describe, expect, it } from "vitest"

import { maskedLanguageModelToGguf, readSafetensors } from "./masked-lm-gguf.js"

const WIDTH = 2
const HIDDEN = 8

/** Distinct, reproducible values so that swapped or transposed tensors change the result. */
const values = (seed: number, length: number) =>
  Array.from({ length }, (_, index) => Math.sin(seed * 7 + index * 1.3))

const head = {
  dense: values(1, WIDTH * WIDTH),
  denseBias: values(2, WIDTH),
  normWeight: values(3, WIDTH),
  normBias: values(4, WIDTH),
}
const lastNorm = { weight: values(5, WIDTH), bias: values(6, WIDTH) }

const checkpoint = (): Record<string, { shape: number[]; data: number[] }> => {
  const layer = "bert.encoder.layer.0"
  const square = (seed: number) => ({ shape: [WIDTH, WIDTH], data: values(seed, WIDTH * WIDTH) })
  const vector = (data: number[]) => ({ shape: [data.length], data })
  return {
    "bert.embeddings.word_embeddings.weight": { shape: [3, WIDTH], data: values(10, 3 * WIDTH) },
    "bert.embeddings.position_embeddings.weight": { shape: [4, WIDTH], data: values(11, 8) },
    "bert.embeddings.token_type_embeddings.weight": { shape: [2, WIDTH], data: values(12, 4) },
    "bert.embeddings.LayerNorm.weight": vector(values(13, WIDTH)),
    "bert.embeddings.LayerNorm.bias": vector(values(14, WIDTH)),
    ...Object.fromEntries(
      ["attention.self.query", "attention.self.key", "attention.self.value"]
        .concat("attention.output.dense")
        .flatMap((name, index) => [
          [`${layer}.${name}.weight`, square(20 + index)],
          [`${layer}.${name}.bias`, vector(values(30 + index, WIDTH))],
        ]),
    ),
    [`${layer}.attention.output.LayerNorm.weight`]: vector(values(40, WIDTH)),
    [`${layer}.attention.output.LayerNorm.bias`]: vector(values(41, WIDTH)),
    [`${layer}.intermediate.dense.weight`]: {
      shape: [HIDDEN, WIDTH],
      data: values(42, HIDDEN * WIDTH),
    },
    [`${layer}.intermediate.dense.bias`]: vector(values(43, HIDDEN)),
    [`${layer}.output.dense.weight`]: { shape: [WIDTH, HIDDEN], data: values(44, WIDTH * HIDDEN) },
    [`${layer}.output.dense.bias`]: vector(values(45, WIDTH)),
    [`${layer}.output.LayerNorm.weight`]: vector(lastNorm.weight),
    [`${layer}.output.LayerNorm.bias`]: vector(lastNorm.bias),
    "cls.predictions.transform.dense.weight": { shape: [WIDTH, WIDTH], data: head.dense },
    "cls.predictions.transform.dense.bias": vector(head.denseBias),
    "cls.predictions.transform.LayerNorm.weight": vector(head.normWeight),
    "cls.predictions.transform.LayerNorm.bias": vector(head.normBias),
  }
}

const safetensors = (tensors: ReturnType<typeof checkpoint>) => {
  let offset = 0
  const header = JSON.stringify({
    __metadata__: { format: "pt" },
    ...Object.fromEntries(
      Object.entries(tensors).map(([name, { shape, data }]) => {
        const start = offset
        offset += data.length * 4
        return [name, { dtype: "F32", shape, data_offsets: [start, offset] }]
      }),
    ),
  })
  const headerBytes = new TextEncoder().encode(header)
  const file = new Uint8Array(8 + headerBytes.length + offset)
  new DataView(file.buffer).setBigUint64(0, BigInt(headerBytes.length), true)
  file.set(headerBytes, 8)
  const data = new Float32Array(Object.values(tensors).flatMap((tensor) => tensor.data))
  file.set(new Uint8Array(data.buffer), 8 + headerBytes.length)
  return file
}

/** Minimal reader for the value types that the converter writes. */
const readGguf = (file: Uint8Array) => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let position = 0
  const u32 = () => view.getUint32((position += 4) - 4, true)
  const u64 = () => Number(view.getBigUint64((position += 8) - 8, true))
  const text = () => {
    const length = u64()
    return new TextDecoder().decode(file.subarray(position, (position += length)))
  }
  const value = (type: number): unknown => {
    if (type === 4) return u32()
    if (type === 6) return view.getFloat32((position += 4) - 4, true)
    if (type === 7) return file[position++] === 1
    if (type === 8) return text()
    if (type !== 9) throw new Error(`Unexpected GGUF value type ${type}`)
    const element = u32()
    return Array.from({ length: u64() }, () => value(element))
  }
  const magic = new TextDecoder().decode(file.subarray(0, (position += 4)))
  const version = u32()
  const tensorCount = u64()
  const entryCount = u64()
  const metadata = new Map(
    Array.from({ length: entryCount }, () => [text(), value(u32())] as const),
  )
  const infos = Array.from({ length: tensorCount }, () => {
    const name = text()
    const shape = Array.from({ length: u32() }, u64)
    return { name, shape, type: u32(), offset: u64() }
  })
  const dataStart = Math.ceil(position / 32) * 32
  const tensors = new Map(
    infos.map(({ name, shape, offset }) => {
      const length = shape.reduce((size, dimension) => size * dimension, 1)
      const start = file.byteOffset + dataStart + offset
      const bytes = file.slice(start - file.byteOffset, start - file.byteOffset + length * 4)
      return [name, { shape, data: [...new Float32Array(bytes.buffer)] }] as const
    }),
  )
  return { magic, version, metadata, tensors }
}

const gelu = (x: number) => {
  // Simpson integration of the normal density keeps the test free of an erf approximation.
  const steps = 200
  const width = x / steps
  const density = (t: number) => Math.exp((-t * t) / 2) / Math.sqrt(2 * Math.PI)
  let area = density(0) + density(x)
  for (let step = 1; step < steps; step++) area += density(step * width) * (step % 2 ? 4 : 2)
  return x * (0.5 + (area * width) / 3)
}
const affine = (weight: readonly number[], bias: readonly number[], input: readonly number[]) =>
  bias.map((start, row) =>
    input.reduce((sum, x, column) => sum + weight[row * input.length + column]! * x, start),
  )
const layerNorm = (
  weight: readonly number[],
  bias: readonly number[],
  input: readonly number[],
) => {
  const mean = input.reduce((sum, x) => sum + x, 0) / input.length
  const variance = input.reduce((sum, x) => sum + (x - mean) ** 2, 0) / input.length
  return input.map((x, index) => ((x - mean) / Math.sqrt(variance)) * weight[index]! + bias[index]!)
}

const convert = () =>
  readGguf(
    maskedLanguageModelToGguf(readSafetensors(safetensors(checkpoint())), { layers: 1, heads: 1 }),
  )

describe("maskedLanguageModelToGguf", () => {
  it("writes the encoder with one additional layer and a placeholder vocabulary", () => {
    const { magic, version, metadata, tensors } = convert()
    expect([magic, version]).toEqual(["GGUF", 3])
    expect(metadata.get("general.architecture")).toBe("bert")
    expect(metadata.get("bert.block_count")).toBe(2)
    expect(metadata.get("bert.context_length")).toBe(4)
    expect(metadata.get("bert.feed_forward_length")).toBe(HIDDEN)
    expect(metadata.get("tokenizer.ggml.tokens")).toEqual(["#0", "#1", "#2"])
    // GGUF lists the fastest-varying dimension first.
    expect(tensors.get("token_embd.weight")?.shape).toEqual([WIDTH, 3])
    expect(tensors.get("blk.0.ffn_up.weight")?.shape).toEqual([WIDTH, HIDDEN])
  })

  it("makes the additional layer compute the prediction-head transform", () => {
    const { tensors } = convert()
    const tensor = (name: string) => tensors.get(name)!.data
    const norm = (name: string, input: readonly number[]) =>
      layerNorm(tensor(`${name}.weight`), tensor(`${name}.bias`), input)
    const encoderOutput = [0.8, -1.7]

    const normalized = norm("blk.0.layer_output_norm", encoderOutput)
    expect(tensor("blk.1.attn_output.weight").every((weight) => weight === 0)).toBe(true)
    const attention = norm("blk.1.attn_output_norm", normalized)
    const activated = affine(
      tensor("blk.1.ffn_up.weight"),
      tensor("blk.1.ffn_up.bias"),
      attention,
    ).map(gelu)
    const residual = affine(
      tensor("blk.1.ffn_down.weight"),
      tensor("blk.1.ffn_down.bias"),
      activated,
    ).map((x, index) => x + attention[index]!)
    const folded = norm("blk.1.layer_output_norm", residual)

    const hidden = layerNorm(lastNorm.weight, lastNorm.bias, encoderOutput)
    const expected = layerNorm(
      head.normWeight,
      head.normBias,
      affine(head.dense, head.denseBias, hidden).map(gelu),
    )
    folded.forEach((x, index) => expect(x).toBeCloseTo(expected[index]!, 4))
  })

  it("rejects a checkpoint without the prediction head", () => {
    const { "cls.predictions.transform.dense.weight": _, ...encoder } = checkpoint()
    expect(() =>
      maskedLanguageModelToGguf(readSafetensors(safetensors(encoder)), { layers: 1, heads: 1 }),
    ).toThrow('Checkpoint has no tensor "cls.predictions.transform.dense.weight"')
  })
})
