import { readGaplessWindow } from '@daw-browser/audio-engine/gapless-window'
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'

import type { AudioSourceMetadata } from '~/lib/audio-source'

const metadataReadCacheBytes = 8 * 1024 * 1024
const maximumSampleRate = 384_000
const maximumChannelCount = 64

/** The file types the audio import picker offers, and the formats an unreadable import names. */
export const audioImportExtensions: `.${string}`[] = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.webm']

const supportedFormats = audioImportExtensions.map((extension) => extension.slice(1).toUpperCase()).join(', ')

class AudioFileMetadataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AudioFileMetadataError'
  }
}

const fail = (message: string): never => {
  throw new AudioFileMetadataError(message)
}

export const readAudioFileMetadata = async (
  file: File,
  signal?: AbortSignal,
): Promise<AudioSourceMetadata> => {
  signal?.throwIfAborted()

  if (file.size < 1) fail('Audio file is empty.')

  const input = new Input({
    source: new BlobSource(file, { maxCacheSize: metadataReadCacheBytes }),
    formats: ALL_FORMATS,
  })

  const abortInput = () => input.dispose()
  signal?.addEventListener('abort', abortInput, { once: true })

  try {
    signal?.throwIfAborted()

    if (!(await input.canRead())) fail(`Audio file has an unsupported or unrecognizable format. Supported formats: ${supportedFormats}.`)
    const track = await input.getPrimaryAudioTrack()

    if (!track) throw new AudioFileMetadataError('File does not contain an audio track.')

    const metadataDuration = await track.getDurationFromMetadata({ skipLiveWait: true })

    const [sampleRate, channelCount] = await Promise.all([
      track.getSampleRate(),
      track.getNumberOfChannels(),
    ])

    // Chromium's decodeAudioData drops MP3 encoder delay/padding and Ogg trailing frames that the container duration
    // counts; the stored length must be the one the decoder returns.
    const gapless = await readGaplessWindow({
      size: file.size,
      sampleRate,
      read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
    })

    const durationSec = gapless ? gapless.frameCount / sampleRate : metadataDuration ?? await track.computeDuration({
      metadataOnly: true,
      skipLiveWait: true,
    })

    if (!Number.isFinite(durationSec) || durationSec <= 0) fail('Audio file has invalid duration metadata.')

    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > maximumSampleRate) {
      fail('Audio file has an unsupported sample rate.')
    }

    if (!Number.isInteger(channelCount) || channelCount <= 0 || channelCount > maximumChannelCount) {
      fail('Audio file has an unsupported channel count.')
    }

    return { durationSec, sampleRate, channelCount }
  } finally {
    signal?.removeEventListener('abort', abortInput)
    input.dispose()
  }
}
