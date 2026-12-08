import { expect, test } from 'bun:test'

import { readGaplessWindow } from './gapless-window'

const fixture = async (name: string) => {
  const file = Bun.file(new URL(`../../../src/lib/media/fixtures/${name}`, import.meta.url).pathname)

  return readGaplessWindow({
    size: file.size,
    sampleRate: name.includes('48k') ? 48_000 : 44_100,
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  })
}

// Expected frame counts are what Chromium's decodeAudioData returns for the same files (see audio-import-length.browser.test.ts).
test('an MP3 with a LAME tag decodes without its encoder delay and padding', async () => {
  expect(await fixture('mp3-cbr-44k.mp3')).toEqual({ leadingFrames: 1105, frameCount: 44_100 })
  expect(await fixture('mp3-vbr-48k.mp3')).toEqual({ leadingFrames: 1105, frameCount: 48_000 })
})

test('an MP3 without a tag keeps every frame', async () => {
  expect(await fixture('mp3-no-xing.mp3')).toBeUndefined()
})

test('an Ogg stream ends at its last granule position, after the Opus pre-skip', async () => {
  expect(await fixture('ogg-vorbis-44k.ogg')).toEqual({ leadingFrames: 0, frameCount: 44_160 })
  expect(await fixture('ogg-opus-48k.ogg')).toEqual({ leadingFrames: 0, frameCount: 48_000 })
})

test('FLAC needs no trim', async () => {
  expect(await fixture('flac-44k.flac')).toBeUndefined()
})
