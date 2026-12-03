import { expect, test } from 'bun:test'
import { createFloat32WavFile } from '../src/lib/freeze/freeze-wav-fixture'
import { inspectControlUploadAudioMetadata } from './control-upload-audio-metadata'

// The server decides an upload's duration, rate and channels from these bytes. A freeze asset is 32-bit float (plan D2).
test('f32-wav-accepted: a MediaBunny 32-bit float stereo WAV passes the server metadata check', async () => {
  const file = await createFloat32WavFile({ name: 'freeze.wav', frames: 48_000 })
  const bytes = new DataView(await file.arrayBuffer())

  // fmt chunk format tag 3 = IEEE float, 32 bits per sample.
  expect(bytes.getUint16(20, true)).toBe(3)
  expect(bytes.getUint16(34, true)).toBe(32)

  await expect(inspectControlUploadAudioMetadata({ file, declaredMimeType: 'audio/wav' })).resolves.toMatchObject({
    durationSec: 1,
    sampleRate: 48_000,
    channelCount: 2,
    detectedMimeType: 'audio/wav',
    detectedCodec: 'pcm-f32',
  })
})

test('f32-wav-accepted: mono and 44.1 kHz float WAVs pass too', async () => {
  const file = await createFloat32WavFile({ name: 'mono.wav', sampleRate: 44_100, channelCount: 1, frames: 4410 })

  await expect(inspectControlUploadAudioMetadata({ file, declaredMimeType: 'audio/wav' })).resolves.toMatchObject({ sampleRate: 44_100, channelCount: 1, detectedCodec: 'pcm-f32' })
})
