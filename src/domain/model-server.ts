import { Context, Schema } from "effect"

import { ChannelDeviceSchema } from "./device.js"

/**
 * CLI script for starting further pix processes: the shared model server and searches in other
 * projects. Only the pix executable sets it. Without it, for example in tests and benchmarks, every
 * process starts its own llama-server.
 */
export const ModelServerEntry = Context.Reference<string | undefined>("pix/ModelServerEntry", {
  defaultValue: () => undefined,
})

/** Address and secret of a running model server, stored in a file only the user can read. */
export const ModelServerEndpointSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
})

/** Address and secret of a running model server. */
export type ModelServerEndpoint = typeof ModelServerEndpointSchema.Type

/** Model a client wants to use. */
export const LeaseRequestSchema = Schema.Struct({ model: Schema.String, useCpu: Schema.Boolean })

/** First line of a lease response. The lease lasts until the client closes the connection. */
export const LeaseReplySchema = Schema.Union([
  Schema.Struct({
    url: Schema.String,
    apiKey: Schema.String,
    device: ChannelDeviceSchema,
    source: Schema.String,
  }),
  Schema.Struct({ error: Schema.String }),
])

/** Loaded models and the number of pix processes that use each of them. */
export const ModelServerStatusSchema = Schema.Struct({
  pid: Schema.Int,
  models: Schema.Array(
    Schema.Struct({ model: Schema.String, useCpu: Schema.Boolean, clients: Schema.Int }),
  ),
})

/** Loaded models and the number of pix processes that use each of them. */
export type ModelServerStatus = typeof ModelServerStatusSchema.Type
