// Reads the 32-bit float WAVs a freeze render writes, and compares two renders sample by sample.

export type WavPcm = { sampleRate: number; channelCount: number; frames: number; planes: Float32Array[] }

const chunkAt = (view: DataView, offset: number) => ({
  id: String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3)),
  size: view.getUint32(offset + 4, true),
  body: offset + 8,
})

export const readFloat32Wav = async (file: Blob): Promise<WavPcm> => {
  const view = new DataView(await file.arrayBuffer())
  let channelCount = 0
  let sampleRate = 0
  let format = 0
  let offset = 12

  while (offset + 8 <= view.byteLength) {
    const chunk = chunkAt(view, offset)

    if (chunk.id === 'fmt ') {
      format = view.getUint16(chunk.body, true)
      channelCount = view.getUint16(chunk.body + 2, true)
      sampleRate = view.getUint32(chunk.body + 4, true)
    }

    if (chunk.id === 'data') {
      // 3 is IEEE float; 0xfffe is the extensible header, which these files use for float.
      if (format !== 3 && format !== 0xfffe) throw new Error(`WAV format ${format} is not 32-bit float.`)
      const size = Math.min(chunk.size, view.byteLength - chunk.body)
      const frames = Math.floor(size / (channelCount * 4))
      const planes = Array.from({ length: channelCount }, () => new Float32Array(frames))

      for (let frame = 0; frame < frames; frame += 1) {
        for (let channel = 0; channel < channelCount; channel += 1) {
          planes[channel]![frame] = view.getFloat32(chunk.body + (frame * channelCount + channel) * 4, true)
        }
      }

      return { sampleRate, channelCount, frames, planes }
    }

    offset = chunk.body + chunk.size + (chunk.size % 2)
  }

  throw new Error('WAV has no data chunk.')
}

const db = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-12))

const stats = (planes: readonly Float32Array[], frames: number) => {
  let peak = 0
  let sumSquares = 0

  for (const plane of planes) {
    for (let frame = 0; frame < frames; frame += 1) {
      const value = plane[frame] ?? 0
      peak = Math.max(peak, Math.abs(value))
      sumSquares += value * value
    }
  }

  return { peak, rms: Math.sqrt(sumSquares / Math.max(1, frames * planes.length)) }
}

/** Peak, RMS and the residual of `after - before` relative to `before`, over the longer of the two renders. */
export const compareRenders = (before: WavPcm, after: WavPcm) => {
  const frames = Math.max(before.frames, after.frames)
  const channels = Math.min(before.channelCount, after.channelCount)

  const residual = Array.from({ length: channels }, (_, channel) => Float32Array.from({ length: frames }, (_, frame) => (
    (after.planes[channel]?.[frame] ?? 0) - (before.planes[channel]?.[frame] ?? 0)
  )))

  const reference = stats(before.planes, frames)
  const candidate = stats(after.planes, frames)
  const difference = stats(residual, frames)

  return {
    framesBefore: before.frames,
    framesAfter: after.frames,
    peakBefore: reference.peak,
    peakAfter: candidate.peak,
    rmsBefore: reference.rms,
    rmsAfter: candidate.rms,
    peakDbBefore: db(reference.peak),
    peakDbAfter: db(candidate.peak),
    rmsDbBefore: db(reference.rms),
    rmsDbAfter: db(candidate.rms),
    nullResidualDb: db(difference.rms / Math.max(reference.rms, 1e-12)),
    residualPeak: difference.peak,
  }
}

export const rmsOf = (wav: WavPcm) => stats(wav.planes, wav.frames).rms
export const peakOf = (wav: WavPcm) => stats(wav.planes, wav.frames).peak
