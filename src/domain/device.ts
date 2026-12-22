import { Schema } from "effect"

/** A preferred device that could not load the model, with the cause reported by its runtime. */
const DeviceFallbackSchema = Schema.Struct({
  device: Schema.String,
  reason: Schema.String,
})

/**
 * Device that ran one embedding channel. `device` is the lowercase llama.cpp backend name such as
 * `cuda`, or `external` for a server that pix does not manage.
 */
export const ChannelDeviceSchema = Schema.Struct({
  device: Schema.String,
  fallbacks: Schema.Array(DeviceFallbackSchema),
})

/** Device that ran one embedding channel plus the preferred devices that failed before it. */
export type ChannelDevice = typeof ChannelDeviceSchema.Type

/** Devices that last computed embeddings for the active index. A channel is absent until it ran. */
export const IndexDevicesSchema = Schema.Struct({
  dense: Schema.optionalKey(ChannelDeviceSchema),
  sparse: Schema.optionalKey(ChannelDeviceSchema),
})

/** Devices that last computed embeddings for the active index. */
export type IndexDevices = typeof IndexDevicesSchema.Type
