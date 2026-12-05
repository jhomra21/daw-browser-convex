import { BROWSER_PORTABLE_CORE_SAMPLE_BUDGET_BYTES } from './sampled-instrument-region-budget'

type CacheEntry = {
  promise: Promise<Blob>
  blob?: Blob
}

type FetchRemoteAudio = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export const createRemoteAudioBlobCache = (
  maxBytes: number,
  fetchImpl?: FetchRemoteAudio,
) => {
  const entries = new Map<string, CacheEntry>()
  let retainedBytes = 0

  const clear = () => {
    entries.clear()
    retainedBytes = 0
  }

  const evictFinishedEntries = () => {
    for (const [url, entry] of entries) {
      if (retainedBytes <= maxBytes) break

      if (!entry.blob) continue

      entries.delete(url)
      retainedBytes -= entry.blob.size
    }
  }

  const read = (url: string): Promise<Blob> => {
    const cached = entries.get(url)

    if (cached) {
      entries.delete(url)
      entries.set(url, cached)

      return cached.promise
    }

    let resolveBlob: (blob: Blob) => void = () => {}
    let rejectBlob: (reason: Error) => void = () => {}

    const promise = new Promise<Blob>((resolve, reject) => {
      resolveBlob = resolve
      rejectBlob = reject
    })

    const entry: CacheEntry = { promise }

    entries.set(url, entry)

    const fetchAudio = async () => {
      const response = await (fetchImpl ? fetchImpl(url) : globalThis.fetch(url))

      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)

      return await response.blob()
    }

    void fetchAudio().then((blob) => {
      if (entries.get(url) === entry) {
        if (blob.size <= maxBytes) {
          entry.blob = blob
          retainedBytes += blob.size
          evictFinishedEntries()
        } else {
          entries.delete(url)
        }
      }

      resolveBlob(blob)
    }, (error) => {
      if (entries.get(url) === entry) entries.delete(url)

      rejectBlob(error instanceof Error ? error : new Error(String(error)))
    })

    return promise
  }

  return { read, clear }
}

// Bound encoded downloads to the existing decoded-PCM budget so both representations cannot grow without limit.
const remoteAudioBlobCache = createRemoteAudioBlobCache(BROWSER_PORTABLE_CORE_SAMPLE_BUDGET_BYTES)

export const clearRemoteAudioBlobCache = () => remoteAudioBlobCache.clear()

// Each mediabunny Input opens its own `Range: bytes=0-` stream, so every inspect, waveform window and playback page
// read of a URL source costs a fresh request. Sample URLs are immutable per asset, so one shared in-flight or
// completed download per URL serves every consumer; failures are dropped so the next caller retries.
export const readRemoteAudioBlob = (url: string): Promise<Blob> => remoteAudioBlobCache.read(url)

export const fetchRemoteAudio = async (input: RequestInfo | URL): Promise<Response> => (
  new Response(await readRemoteAudioBlob(input instanceof Request ? input.url : String(input)))
)
