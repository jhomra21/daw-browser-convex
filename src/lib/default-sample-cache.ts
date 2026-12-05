import type { AudioSourceMetadata } from '~/lib/audio-source'
import { loadPeakAssetRecord } from '@daw-browser/waveforms/peak-db'

function toAudioSourceMetadata(input: {
  durationSec: number
  sampleRate: number
  channelCount: number
}): AudioSourceMetadata {
  return {
    durationSec: input.durationSec,
    sampleRate: input.sampleRate,
    channelCount: input.channelCount,
  }
}

export async function loadCachedDefaultSampleMetadata(assetKey: string): Promise<AudioSourceMetadata | null> {
  const record = await loadPeakAssetRecord(assetKey)

  if (!record) return null

  return toAudioSourceMetadata(record)
}
