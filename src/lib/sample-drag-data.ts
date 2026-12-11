import { isJsonNumber, isJsonObject, isJsonString, sanitizeAudioSourceKind, type AudioSourceKind, type DrumRackSampleAssignment, type JsonValue } from '@daw-browser/shared'
import type { AudioSourceMetadata } from './audio-source'

export const SAMPLE_DRAG_DATA_TYPE = 'application/x-mediabunny-sample'

export type SampleDragReference = {
  url: string
  name?: string
  mimeType?: string
  duration?: number
  assetKey: string
  sourceKind: AudioSourceKind
  source?: AudioSourceMetadata
}

export type SampleDragData = SampleDragReference & {
  duration: number
  source: AudioSourceMetadata
}

// The fields a device stores for a sample: the drag payload also carries a duration and a MIME type, which stored params refuse.
export const toDeviceSample = (sample: SampleDragData): DrumRackSampleAssignment => ({
  assetKey: sample.assetKey,
  url: sample.url,
  name: sample.name,
  sourceKind: sample.sourceKind,
  source: sample.source,
})

export function serializeSampleDragData(sample: SampleDragReference): string {
  return JSON.stringify({
    url: sample.url,
    name: sample.name,
    mimeType: sample.mimeType,
    duration: sample.duration,
    assetKey: sample.assetKey,
    sourceKind: sample.sourceKind,
    source: sample.source,
  })
}

export function parseSampleDragData(raw: string): SampleDragReference | null {
  try {
    const input: JsonValue = JSON.parse(raw)

    if (!isJsonObject(input)) return null
    const duration = input.duration
    const assetKey = input.assetKey
    const sourceKind = isJsonString(input.sourceKind) ? sanitizeAudioSourceKind(input.sourceKind) : undefined
    const source = input.source

    if (duration !== undefined && !(isJsonNumber(duration) && duration > 0)) return null

    if (!isJsonString(input.url) || !input.url) return null

    if (!isJsonString(assetKey) || !assetKey) return null

    if (!sourceKind) return null

    if (source === undefined) {
      return {
        url: input.url,
        name: isJsonString(input.name) ? input.name : undefined,
        mimeType: isJsonString(input.mimeType) ? input.mimeType : undefined,
        duration: undefined,
        assetKey,
        sourceKind,
      }
    }

    if (!isJsonObject(source)) return null
    const durationSec = source.durationSec
    const sampleRate = source.sampleRate
    const channelCount = source.channelCount

    if (!(isJsonNumber(durationSec) && durationSec > 0)) return null

    if (!(isJsonNumber(sampleRate) && sampleRate > 0)) return null

    if (!(isJsonNumber(channelCount) && channelCount > 0)) return null

    return {
      url: input.url,
      name: isJsonString(input.name) ? input.name : undefined,
      mimeType: isJsonString(input.mimeType) ? input.mimeType : undefined,
      duration: isJsonNumber(duration) ? duration : undefined,
      assetKey,
      sourceKind,
      source: { durationSec, sampleRate, channelCount },
    }
  } catch {
    return null
  }
}
