import { expect, test } from 'bun:test'

import { createAudioPcmSourceDescriptor, decodeAudioPages, decodedSampleStartFrame, inspectAudioSourceMetadata } from './media-pages'
import type { DecodedAudioPage } from '@daw-browser/shared'

const writeAscii = (bytes: Uint8Array, offset: number, value: string) => {
  bytes.set(new TextEncoder().encode(value), offset)
}

const wave = () => {
  const frames = 5
  const bytes = new Uint8Array(44 + frames * 2)
  const view = new DataView(bytes.buffer)
  writeAscii(bytes, 0, 'RIFF')
  view.setUint32(4, bytes.byteLength - 8, true)
  writeAscii(bytes, 8, 'WAVE')
  writeAscii(bytes, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 48_000, true)
  view.setUint32(28, 96_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(bytes, 36, 'data')
  view.setUint32(40, frames * 2, true)

  for (let frame = 0; frame < frames; frame += 1) {
    view.setInt16(44 + frame * 2, (frame + 1) * 1000, true)
  }

  return bytes
}

const dataUrl = (bytes: Uint8Array) => {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')

  return `data:audio/wav;base64,${btoa(binary)}`
}

class WholeFileReadForbidden extends File {
  override arrayBuffer(): Promise<ArrayBuffer> {
    return Promise.reject(new Error('whole-file-array-buffer-read'))
  }
}

const pageSummary = (pages: DecodedAudioPage[]) => pages.map((page) => ({
  startFrame: page.startFrame,
  frameCount: page.frameCount,
  sampleRate: page.sampleRate,
  channelCount: page.channelCount,
}))

const collectPages = async (
  source: Parameters<typeof decodeAudioPages>[0],
  options: Parameters<typeof decodeAudioPages>[1] = { pageFrames: 2 },
) => {
  const pages: DecodedAudioPage[] = []

  for await (const page of decodeAudioPages(source, options)) pages.push(page)

  return pages
}

test('splits decoded media into fixed-size pages without File.arrayBuffer()', async () => {
  const file = new WholeFileReadForbidden([wave()], 'paged.wav', { type: 'audio/wav' })
  const pages = await collectPages(file)

  expect(pageSummary(pages)).toEqual([
    { startFrame: 0, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 2, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 4, frameCount: 1, sampleRate: 48_000, channelCount: 1 },
  ])
  expect(pages.every((page) => page.planes.every((plane) => plane.length <= 2))).toBe(true)
})

test('decodes URL-backed media through the same bounded page path', async () => {
  const pages = await collectPages(dataUrl(wave()))

  expect(pageSummary(pages)).toEqual([
    { startFrame: 0, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 2, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 4, frameCount: 1, sampleRate: 48_000, channelCount: 1 },
  ])
})

test('clips an exact inclusive-start exclusive-end frame range', async () => {
  const pages = await collectPages(dataUrl(wave()), {
    startSec: 1 / 48_000,
    endSec: 4 / 48_000,
    pageFrames: 2,
  })

  expect(pageSummary(pages)).toEqual([
    { startFrame: 1, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 3, frameCount: 1, sampleRate: 48_000, channelCount: 1 },
  ])
  expect(pages.flatMap((page) => [...(page.planes[0] ?? [])])).toEqual([
    2000 / 32768,
    3000 / 32768,
    4000 / 32768,
  ])
})

test('prefers exact integer frame bounds over seconds rounding', async () => {
  const pages = await collectPages(dataUrl(wave()), {
    startSec: 7 / 48_000,
    endSec: 19 / 48_000,
    startFrame: 1,
    endFrame: 4,
    pageFrames: 2,
  })

  expect(pageSummary(pages)).toEqual([
    { startFrame: 1, frameCount: 2, sampleRate: 48_000, channelCount: 1 },
    { startFrame: 3, frameCount: 1, sampleRate: 48_000, channelCount: 1 },
  ])
})

test('concatenates adjacent ranges without duplicate or omitted frames', async () => {
  const whole = await collectPages(dataUrl(wave()), { pageFrames: 2 })

  const first = await collectPages(dataUrl(wave()), {
    startSec: 0,
    endSec: 2 / 48_000,
    pageFrames: 2,
  })

  const second = await collectPages(dataUrl(wave()), {
    startSec: 2 / 48_000,
    endSec: 5 / 48_000,
    pageFrames: 2,
  })

  expect(first.flatMap((page) => [...(page.planes[0] ?? [])]).concat(
    second.flatMap((page) => [...(page.planes[0] ?? [])]),
  )).toEqual(whole.flatMap((page) => [...(page.planes[0] ?? [])]))
  expect(first.at(-1)?.startFrame).toBe(0)
  expect(second[0]?.startFrame).toBe(2)
  expect(second.at(-1)?.frameCount).toBe(1)
})

test('honors cancellation before media decoding starts', async () => {
  const controller = new AbortController()
  controller.abort()

  await expect(collectPages(dataUrl(wave()), {
    pageFrames: 2,
    signal: controller.signal,
  })).rejects.toMatchObject({ name: 'AbortError' })
})

test('applies and validates page size for AudioBuffer sources', async () => {
  const buffer: AudioBuffer = {
    duration: 1,
    length: 4,
    numberOfChannels: 1,
    sampleRate: 4,
    getChannelData: () => new Float32Array(4),
    copyFromChannel: (destination, _channelNumber, bufferOffset = 0) => {
      destination.set([0, 1, 2, 3].slice(bufferOffset, bufferOffset + destination.length))
    },
    copyToChannel: () => undefined,
  }

  const descriptor = createAudioPcmSourceDescriptor({
    identity: 'audio-buffer',
    durationSec: 1,
    frameCount: 4,
    sampleRate: 4,
    channelCount: 1,
    source: buffer,
    pageFrames: 2,
  })

  const pages = []

  for await (const page of descriptor.readPages()) pages.push(page)

  expect(pageSummary(pages)).toEqual([
    { startFrame: 0, frameCount: 2, sampleRate: 4, channelCount: 1 },
    { startFrame: 2, frameCount: 2, sampleRate: 4, channelCount: 1 },
  ])
  await expect(Promise.resolve().then(() => createAudioPcmSourceDescriptor({
    identity: 'audio-buffer',
    durationSec: 1,
    frameCount: 4,
    sampleRate: 4,
    channelCount: 1,
    source: buffer,
    pageFrames: 0,
  }))).rejects.toThrow('Audio source page size')
})

test('bounds a stalled remote request without weakening explicit cancellation', async () => {
  const fetchCalls: number[] = []

  const pages = decodeAudioPages('https://stall.example/audio.wav', {
    remoteRequestTimeoutMs: 10,
    remoteMaxRetries: 0,
    fetchFn: Object.assign(async (_input: URL | RequestInfo, init?: RequestInit) => {
      fetchCalls.push(1)

      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    }, { preconnect: globalThis.fetch.preconnect }),
  })

  await expect(pages.next()).rejects.toThrow('timed out')
  expect(fetchCalls).toEqual([1])
})

test('stops retrying a remote source after the configured finite retry count', async () => {
  let fetchCalls = 0

  const pages = decodeAudioPages('https://retry.example/audio.wav', {
    remoteRequestTimeoutMs: 100,
    remoteMaxRetries: 0,
    fetchFn: Object.assign(async () => {
      fetchCalls += 1
      throw new Error('retryable failure')
    }, { preconnect: globalThis.fetch.preconnect }),
  })

  await expect(pages.next()).rejects.toThrow('retryable failure')
  expect(fetchCalls).toBe(1)
})

// Bun has no MP3 decoder, so reading pages ends in a decoder error; the gapless window is read before the first sample.
const drainPages = async (...args: Parameters<typeof collectPages>) => {
  try {
    await collectPages(...args)

    return ''
  } catch (error) {
    return String(error)
  }
}

const rangedFetch = (bytes: Uint8Array<ArrayBuffer>, honorRange: boolean, ranges: string[] = []) => Object.assign(async (_input: URL | RequestInfo, init?: RequestInit) => {
  const range = new Headers(init?.headers).get('Range')
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)

  if (range) ranges.push(range)

  if (!honorRange || !match) return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } })
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]) + 1, bytes.length) : bytes.length

  return new Response(bytes.slice(start, end), {
    status: 206,
    headers: { 'content-range': `bytes ${start}-${end - 1}/${bytes.length}`, 'content-length': String(end - start) },
  })
}, { preconnect: globalThis.fetch.preconnect })

test('inspects a URL-backed MP3 at the length the decoder returns, through range reads', async () => {
  const file = Bun.file(new URL('../../../src/lib/media/fixtures/mp3-cbr-44k.mp3', import.meta.url).pathname)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const ranges: string[] = []

  const metadata = await inspectAudioSourceMetadata('https://ranged.example/audio.mp3', {
    fetchFn: rangedFetch(bytes, true, ranges),
  })

  expect(Math.round((metadata.durationSec ?? 0) * metadata.sampleRate)).toBe(44_100)
  expect(ranges.length).toBeGreaterThan(0)
})

// Mediabunny streams a 200 response sequentially, so such a server played before gapless windows existed and must keep doing so.
test('reads a URL-backed MP3 from a server that ignores range requests, without a gapless window', async () => {
  const file = Bun.file(new URL('../../../src/lib/media/fixtures/mp3-cbr-44k.mp3', import.meta.url).pathname)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const fetchFn = rangedFetch(bytes, false)

  const metadata = await inspectAudioSourceMetadata('https://whole.example/audio.mp3', { fetchFn, remoteMaxRetries: 0 })
  expect(metadata.durationSec).toBeGreaterThan(1)

  expect(await drainPages('https://whole.example/audio.mp3', { fetchFn, remoteMaxRetries: 0 })).not.toContain('range reads')
})

test('reads the gapless window once per descriptor, however many times its pages are read', async () => {
  const file = Bun.file(new URL('../../../src/lib/media/fixtures/mp3-cbr-44k.mp3', import.meta.url).pathname)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const ranges: string[] = []
  const fetchFn = rangedFetch(bytes, true, ranges)

  const descriptor = createAudioPcmSourceDescriptor({
    identity: 'mp3',
    durationSec: 1,
    frameCount: 44_100,
    sampleRate: 44_100,
    channelCount: 2,
    source: 'https://ranged.example/audio.mp3',
    fetchFn,
  })

  const gaplessReads = () => ranges.filter((range) => /^bytes=\d+-\d+$/.test(range)).length

  const drain = async (options?: Parameters<typeof descriptor.readPages>[0]) => {
    try {
      for await (const page of descriptor.readPages(options)) void page
    } catch {}
  }

  await drain()
  const afterFirst = gaplessReads()
  await drain({ startSec: 0.25, endSec: 0.5 })

  expect(afterFirst).toBeGreaterThan(0)
  expect(gaplessReads()).toBe(afterFirst)
})

test('a page read that joins another read\'s gapless window is not failed by that read\'s abort', async () => {
  const file = Bun.file(new URL('../../../src/lib/media/fixtures/mp3-cbr-44k.mp3', import.meta.url).pathname)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const served = rangedFetch(bytes, true)
  const { promise: firstWindowRequested, resolve: windowRequested } = Promise.withResolvers<void>()

  let windowRequests = 0

  // The first gapless request, the one the aborted read makes, hangs until its signal aborts.
  const fetchFn = Object.assign(async (input: URL | RequestInfo, init?: RequestInit) => {
    const signal = init?.signal

    if (signal && new Headers(init?.headers).get('Range') === 'bytes=0-9' && (windowRequests += 1) === 1) {
      windowRequested()
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }

    return served(input, init)
  }, { preconnect: globalThis.fetch.preconnect })

  const descriptor = createAudioPcmSourceDescriptor({
    identity: 'mp3',
    durationSec: 1,
    frameCount: 44_100,
    sampleRate: 44_100,
    channelCount: 2,
    source: 'https://ranged.example/audio.mp3',
    fetchFn,
  })

  const drain = async (options?: Parameters<typeof descriptor.readPages>[0]) => {
    try {
      for await (const page of descriptor.readPages(options)) void page

      return ''
    } catch (error) {
      return String(error)
    }
  }

  const controller = new AbortController()
  const first = drain({ signal: controller.signal })
  await firstWindowRequested
  const second = drain()
  // Lets the second read open its input and wait on the shared window before the first aborts.
  await Bun.sleep(50)
  controller.abort()
  await first

  expect((await second).toLowerCase()).not.toContain('abort')
})

test('anchors decoded samples to the first media timestamp', () => {
  expect(decodedSampleStartFrame(10.25, 10.25, 48_000)).toBe(0)
  expect(decodedSampleStartFrame(10.25 + 1 / 48_000, 10.25, 48_000)).toBe(1)
  expect(decodedSampleStartFrame(12.25, 10.25, 48_000)).toBe(96_000)
  expect(decodedSampleStartFrame(-1.75, -2.0, 48_000)).toBe(12_000)
  expect(decodedSampleStartFrame(3.5, 3.5, 48_000)).toBe(0)
})
