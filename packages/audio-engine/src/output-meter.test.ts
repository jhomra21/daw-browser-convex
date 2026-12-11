import { expect, test } from 'bun:test'
import { decodeOutputMeterBlock, outputMeterBlockBytes } from './output-meter'
import { readPortableWasmOutputMetersMessage } from './portable-wasm-protocol'

type Entry = { id: bigint; square: [number, number]; peak: [number, number] }

// daw_audio_meter_block: frame_count u32, entry_count u32, then 24-byte entries (node_id u64, mean_square f32 x2, peak f32 x2).
const encode = (littleEndian: boolean, entries: readonly Entry[], frames = 1600) => {
  const view = new DataView(new ArrayBuffer(outputMeterBlockBytes))
  view.setUint32(0, frames, littleEndian)
  view.setUint32(4, entries.length, littleEndian)

  entries.forEach((entry, index) => {
    const base = 8 + index * 24
    view.setBigUint64(base, entry.id, littleEndian)
    view.setFloat32(base + 8, entry.square[0], littleEndian)
    view.setFloat32(base + 12, entry.square[1], littleEndian)
    view.setFloat32(base + 16, entry.peak[0], littleEndian)
    view.setFloat32(base + 20, entry.peak[1], littleEndian)
  })

  return view
}

test('the meter block is 8 bytes of header and 64 entries of 24 bytes', () => {
  expect(outputMeterBlockBytes).toBe(8 + 64 * 24)
})

test('an entry reads as the RMS of its mean square, capped at 1, and clips at a peak of full scale', () => {
  const entries: Entry[] = [
    { id: 7n, square: [0.25, 0.0625], peak: [0.5, 0.25] },
    { id: 8n, square: [4, 0], peak: [1, 0] },
    { id: 9n, square: [0.01, 0.01], peak: [0.9999, 0.2] },
  ]

  for (const littleEndian of [true, false]) {
    const [quiet, loud, nearly] = decodeOutputMeterBlock(encode(littleEndian, entries), 0, littleEndian) ?? []
    expect(quiet).toEqual({ nodeId: 7n, left: 0.5, right: 0.25, clipped: false })
    expect(loud).toEqual({ nodeId: 8n, left: 1, right: 0, clipped: true })
    expect(nearly?.clipped).toBe(false)
  }
})

test('a block of no frames, no entries, too many entries or too few bytes has no levels', () => {
  expect(decodeOutputMeterBlock(encode(true, [], 1600), 0, true)).toEqual([])
  expect(decodeOutputMeterBlock(encode(true, [{ id: 1n, square: [0, 0], peak: [0, 0] }], 0), 0, true)).toBeNull()
  const crowded = encode(true, [])
  crowded.setUint32(4, 65, true)
  expect(decodeOutputMeterBlock(crowded, 0, true)).toBeNull()
  expect(decodeOutputMeterBlock(new DataView(new ArrayBuffer(outputMeterBlockBytes - 1)), 0, true)).toBeNull()
})

test('a non-finite level reads as silence', () => {
  const [entry] = decodeOutputMeterBlock(encode(true, [{ id: 1n, square: [Number.NaN, Number.POSITIVE_INFINITY], peak: [Number.NaN, 0] }]), 0, true) ?? []
  expect(entry).toEqual({ nodeId: 1n, left: 0, right: 0, clipped: false })
})

test('the protocol reads only a meter message of exactly one block', () => {
  const bytes = new Uint8Array(outputMeterBlockBytes)
  expect(readPortableWasmOutputMetersMessage({ version: 2, type: 'output-meters', bytes })).toEqual({ version: 2, type: 'output-meters', bytes })
  expect(readPortableWasmOutputMetersMessage({ version: 2, type: 'output-meters', bytes: new Uint8Array(8) })).toBeNull()
  expect(readPortableWasmOutputMetersMessage({ version: 1, type: 'output-meters', bytes })).toBeNull()
  expect(readPortableWasmOutputMetersMessage({ version: 2, type: 'device-tap', bytes })).toBeNull()
})
