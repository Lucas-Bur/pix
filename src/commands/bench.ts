import { Effect } from "effect"
import { Command, Flag } from "effect/cli"

import { BenchProject } from "../application/bench-project.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../domain/numeric.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

const DEFAULT_BATCH_SIZES = [1, 4, 8, 16]
const DEFAULT_SPARSE_BATCH_SIZES = [1, 2, 4, 8]

/** CLI command: pix bench */
export const benchCommand = Command.make(
  "bench",
  {
    warmup: Flag.Int("warmup").pipe(
      Flag.withSchema(NonNegativeIntSchema),
      Flag.withMetavar("COUNT"),
      Flag.withDescription("Batches before each measurement starts (default: 2)"),
      Flag.withDefault(2),
    ),
    measureBatches: Flag.Int("measure-batches").pipe(
      Flag.withSchema(PositiveIntSchema),
      Flag.withMetavar("COUNT"),
      Flag.withDescription("Measured batches per batch size (default: 10)"),
      Flag.withDefault(10),
    ),
    batchSize: Flag.Int("batch-size").pipe(
      Flag.withSchema(PositiveIntSchema),
      Flag.withMetavar("COUNT"),
      Flag.withDescription("Dense batch size to measure; may be repeated (default: 1,4,8,16)"),
      Flag.atLeast(0),
    ),
    sparseBatchSize: Flag.Int("sparse-batch-size").pipe(
      Flag.withSchema(PositiveIntSchema),
      Flag.withMetavar("COUNT"),
      Flag.withDescription("Sparse batch size to measure; may be repeated (default: 1,2,4,8)"),
      Flag.atLeast(0),
    ),
    timeout: Flag.Int("timeout").pipe(
      Flag.withSchema(PositiveIntSchema),
      Flag.withMetavar("SECONDS"),
      Flag.withDescription("Limit for each measurement in seconds (default: 60)"),
      Flag.withDefault(60),
    ),
    apply: Flag.Boolean("apply").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Write the fastest batch sizes to .pix/config.json"),
    ),
  },
  ({ batchSize, sparseBatchSize, apply, ...options }) =>
    Effect.gen(function* () {
      const project = yield* BenchProject
      const result = yield* project.bench({
        ...options,
        batchSizes: batchSize.length > 0 ? batchSize : DEFAULT_BATCH_SIZES,
        sparseBatchSizes: sparseBatchSize.length > 0 ? sparseBatchSize : DEFAULT_SPARSE_BATCH_SIZES,
      })
      if (apply) yield* project.applyResult(result)
      yield* (yield* Display).json(result)
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Measure how fast this machine embeds chunks of this project with different batch sizes. Saves nothing without --apply",
  ),
  Command.withShortDescription("Benchmark embedding batch sizes"),
  Command.withExamples([
    { command: "pix bench", description: "Measure the default batch sizes" },
    { command: "pix bench --apply", description: "Measure and save the fastest batch sizes" },
  ]),
)
