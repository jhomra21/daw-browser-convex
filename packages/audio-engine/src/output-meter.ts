// What the audio core measures of every live node's output (daw_audio_meter_block): the post-fader level the track and
// master meters draw. The core fills the same block in the browser; this is its decoded form, read the way the Mac host's
// meter entries are: RMS capped at 1, and a peak of full scale clips.

export const outputMeterMaxNodes = 64
const entryBytes = 24
const headerBytes = 8

export const outputMeterBlockBytes = headerBytes + outputMeterMaxNodes * entryBytes

export type OutputMeterEntry = {
  nodeId: bigint
  left: number
  right: number
  clipped: boolean
}

const rms = (meanSquare: number) => Number.isFinite(meanSquare) ? Math.min(1, Math.sqrt(Math.max(0, meanSquare))) : 0

// The block as bytes in either byte order. A block of no frames, or one that claims more entries than the core has, is no block.
export const decodeOutputMeterBlock = (view: DataView, offset: number, littleEndian: boolean): OutputMeterEntry[] | null => {
  if (view.byteLength < offset + outputMeterBlockBytes) return null
  const frameCount = view.getUint32(offset, littleEndian)
  const entryCount = view.getUint32(offset + 4, littleEndian)

  if (frameCount === 0 || entryCount > outputMeterMaxNodes) return null
  const entries: OutputMeterEntry[] = []

  for (let index = 0; index < entryCount; index += 1) {
    const base = offset + headerBytes + index * entryBytes

    entries.push({
      nodeId: view.getBigUint64(base, littleEndian),
      left: rms(view.getFloat32(base + 8, littleEndian)),
      right: rms(view.getFloat32(base + 12, littleEndian)),
      clipped: Math.max(view.getFloat32(base + 16, littleEndian), view.getFloat32(base + 20, littleEndian)) >= 1,
    })
  }

  return entries
}
