import type { IndexDevices } from "../../domain/device.js"

const LABELS = { dense: "Dense", sparse: "Sparse" } as const

const channels = ["dense", "sparse"] as const

/** One line per channel that names the device it ran on. */
export const formatDevices = (devices: IndexDevices): readonly string[] =>
  channels.flatMap((channel) => {
    const entry = devices[channel]
    return entry ? [`${LABELS[channel]} device: ${entry.device}`] : []
  })

/** One warning per channel that could not run on a preferred device, including the reasons. */
export const formatDeviceWarnings = (devices: IndexDevices): readonly string[] =>
  channels.flatMap((channel) => {
    const entry = devices[channel]
    if (!entry || entry.fallbacks.length === 0) return []
    const reasons = entry.fallbacks.map(
      ({ device, reason }) => `${device.toUpperCase()}: ${reason}`,
    )
    return [`${LABELS[channel]} fell back to ${entry.device}. ${reasons.join("; ")}`]
  })
