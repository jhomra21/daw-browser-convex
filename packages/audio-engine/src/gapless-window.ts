/**
 * Chromium's decodeAudioData drops the encoder delay and padding that MP3 (LAME/Xing tag) and Ogg (last granule
 * position, Opus pre-skip) record, but the container's own frame count and Mediabunny's packet decode keep them. The
 * window below is the span of container frames the platform decoder keeps, so imported metadata, page decoding and
 * decoded buffers all describe the same audio.
 */
export type GaplessWindow = {
  /** Container frames dropped before the first decoded frame. */
  leadingFrames: number
  /** Frames the platform decoder returns. */
  frameCount: number
}

type GaplessSource = {
  size: number
  sampleRate: number
  /** Reads the byte range [start, end) clamped to the file. */
  read: (start: number, end: number) => Promise<Uint8Array>
}

const mp3HeadBytes = 4096
const oggHeadBytes = 4096

// An Ogg page is at most 65307 bytes, so the last page header starts inside this tail.
const oggTailBytes = 65_536
const opusGranuleRate = 48_000

// Samples the MPEG decoder itself delays, which ffmpeg (and so Chromium) skips on top of the encoder delay.
const mp3DecoderDelayFrames = 529

const lameEncoders = ['LAME', 'Lavc', 'Lavf']

const ascii = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length))

const findAscii = (bytes: Uint8Array, text: string, from = 0) => {
  const needle = Array.from(text, (character) => character.charCodeAt(0))

  for (let index = from; index + needle.length <= bytes.length; index += 1) {
    if (needle.every((value, offset) => bytes[index + offset] === value)) return index
  }

  return -1
}

const readMp3Window = async (source: GaplessSource, prefix: Uint8Array): Promise<GaplessWindow | undefined> => {
  let start = 0

  if (ascii(prefix, 0, 3) === 'ID3' && prefix.length === 10) {
    const [, , , , , flags = 0, a = 0, b = 0, c = 0, d = 0] = prefix

    start = 10 + ((a & 0x7f) << 21 | (b & 0x7f) << 14 | (c & 0x7f) << 7 | (d & 0x7f)) + (flags & 0x10 ? 10 : 0)
  }

  const head = await source.read(start, start + mp3HeadBytes)

  for (let frame = 0; frame + 4 <= head.length; frame += 1) {
    const [first = 0, second = 0, third = 0, fourth = 0] = head.subarray(frame, frame + 4)
    const version = (second >> 3) & 3
    const isLayer3 = ((second >> 1) & 3) === 1

    if (first !== 0xff || (second & 0xe0) !== 0xe0 || version === 1 || !isLayer3 || (third >> 4) === 15 || ((third >> 2) & 3) === 3) continue

    // A first frame that is not a tag frame means a stream without gapless data.
    const lowSampleRate = version !== 3
    const mono = (fourth >> 6) === 3
    const sideInfoBytes = lowSampleRate ? (mono ? 9 : 17) : (mono ? 17 : 32)
    const tag = frame + 4 + sideInfoBytes

    if (!['Xing', 'Info'].includes(ascii(head, tag, 4))) return undefined

    const flags = new DataView(head.buffer, head.byteOffset + tag + 4, 4).getUint32(0)

    if (!(flags & 1)) return undefined

    const frames = new DataView(head.buffer, head.byteOffset + tag + 8, 4).getUint32(0)
    const lame = tag + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)

    if (lame + 24 > head.length || !lameEncoders.includes(ascii(head, lame, 4))) return undefined

    const [high = 0, middle = 0, low = 0] = head.subarray(lame + 21, lame + 24)
    const encoderDelay = high << 4 | middle >> 4
    const encoderPadding = (middle & 15) << 8 | low
    const leadingFrames = encoderDelay + mp3DecoderDelayFrames
    const frameCount = frames * (lowSampleRate ? 576 : 1152) - leadingFrames - Math.max(0, encoderPadding - mp3DecoderDelayFrames)

    return frameCount > 0 ? { leadingFrames, frameCount } : undefined
  }

  return undefined
}

const lastGranulePosition = (tail: Uint8Array) => {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)

  for (let page = tail.length - 27; page >= 0; page -= 1) {
    if (ascii(tail, page, 4) !== 'OggS' || tail[page + 4] !== 0) continue
    const granule = view.getBigInt64(page + 6, true)

    if (granule >= 0n) return Number(granule)
  }

  return undefined
}

const readOggWindow = async (source: GaplessSource): Promise<GaplessWindow | undefined> => {
  const head = await source.read(0, oggHeadBytes)
  const opus = findAscii(head, 'OpusHead')

  if (opus < 0 && findAscii(head, '\x01vorbis') < 0) return undefined
  const tail = await source.read(Math.max(0, source.size - oggTailBytes), source.size)
  const granule = lastGranulePosition(tail)

  if (granule === undefined) return undefined

  const frameCount = opus < 0
    ? granule
    : Math.round((granule - new DataView(head.buffer, head.byteOffset + opus + 10, 2).getUint16(0, true)) * source.sampleRate / opusGranuleRate)

  return frameCount > 0 ? { leadingFrames: 0, frameCount } : undefined
}

/** Undefined when the container carries no gapless data, so its own frame count already is the decoded one. */
export const readGaplessWindow = async (source: GaplessSource): Promise<GaplessWindow | undefined> => {
  // One read serves the magic check and the ID3 header size.
  const prefix = await source.read(0, 10)

  if (ascii(prefix, 0, 4) === 'OggS') return readOggWindow(source)

  return ascii(prefix, 0, 3) === 'ID3' || (prefix[0] === 0xff && ((prefix[1] ?? 0) & 0xe0) === 0xe0)
    ? readMp3Window(source, prefix)
    : undefined
}
