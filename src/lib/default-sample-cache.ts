import type { AudioSourceMetadata } from '~/lib/audio-source'
import { readAudioFileMetadata } from '~/lib/media/audio-file-metadata'
import { readRemoteAudioBlob } from '~/lib/remote-audio-blob-cache'
import { createPeakAssetRecord } from '@daw-browser/waveforms/extract-peaks'
import { loadPeakAssetRecord, storePeakAssetRecord } from '@daw-browser/waveforms/peak-db'
import type { SampleDragData, SampleDragReference } from './sample-drag-data'

export type DefaultSampleMetadataReference = {
  assetKey: string
  url: string
  name: string
  mimeType?: string
}

type DefaultSampleMetadataDependencies = {
  load: (assetKey: string) => Promise<AudioSourceMetadata | null>
  save: (assetKey: string, metadata: AudioSourceMetadata) => Promise<void>
  download: (url: string) => Promise<Blob>
  inspect: (blob: Blob, name: string, mimeType?: string) => Promise<AudioSourceMetadata>
}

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

export const createDefaultSampleMetadataResolver = (dependencies: DefaultSampleMetadataDependencies) => {
  const pending = new Map<string, Promise<AudioSourceMetadata>>()

  const resolve = async (sample: DefaultSampleMetadataReference): Promise<AudioSourceMetadata> => {
    const cached = await dependencies.load(sample.assetKey)

    if (cached) return cached

    const existing = pending.get(sample.assetKey)

    if (existing) return existing

    const request = (async () => {
      const blob = await dependencies.download(sample.url)
      const metadata = await dependencies.inspect(blob, sample.name, sample.mimeType)

      await dependencies.save(sample.assetKey, metadata)

      return metadata
    })()

    pending.set(sample.assetKey, request)

    try {
      return await request
    } finally {
      if (pending.get(sample.assetKey) === request) pending.delete(sample.assetKey)
    }
  }

  return { resolve }
}

const defaultSampleMetadataResolver = createDefaultSampleMetadataResolver({
  load: loadCachedDefaultSampleMetadata,
  save: async (assetKey, metadata) => {
    await storePeakAssetRecord(createPeakAssetRecord({
      durationSec: metadata.durationSec,
      frameCount: Math.round(metadata.durationSec * metadata.sampleRate),
      sampleRate: metadata.sampleRate,
      channelCount: metadata.channelCount,
    }, assetKey))
  },
  download: readRemoteAudioBlob,
  inspect: async (blob, name, mimeType) => readAudioFileMetadata(
    new File([blob], name, { type: mimeType ?? blob.type }),
  ),
})

export const resolveDefaultSampleMetadata = (sample: DefaultSampleMetadataReference) => (
  defaultSampleMetadataResolver.resolve(sample)
)

export const resolveDefaultSampleReference = async (
  sample: SampleDragReference,
): Promise<SampleDragData | null> => {
  if (sample.source && sample.duration) {
    return { ...sample, source: sample.source, duration: sample.duration }
  }

  if (!sample.assetKey.startsWith('asset:default:')) return null

  const source = await resolveDefaultSampleMetadata({
    assetKey: sample.assetKey,
    url: sample.url,
    name: sample.name ?? 'Sample',
    mimeType: sample.mimeType,
  })

  return { ...sample, source, duration: source.durationSec }
}
