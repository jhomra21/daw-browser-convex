const MAX_BLOB_ENTRIES = 16

const blobs = new Map<string, Promise<Blob>>()

const download = async (url: string) => {
  const response = await fetch(url)

  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)

  return await response.blob()
}

// Each mediabunny Input opens its own `Range: bytes=0-` stream, so every inspect, waveform window and playback page
// read of a URL source costs a fresh request. Sample URLs are immutable per asset, so one shared in-flight or
// completed download per URL serves every consumer; failures are dropped so the next caller retries.
export const readRemoteAudioBlob = (url: string): Promise<Blob> => {
  const cached = blobs.get(url)

  if (cached) {
    blobs.delete(url)
    blobs.set(url, cached)

    return cached
  }

  const pending = download(url)
  blobs.set(url, pending)
  pending.catch(() => {
    if (blobs.get(url) === pending) blobs.delete(url)
  })

  for (const oldest of blobs.keys()) {
    if (blobs.size <= MAX_BLOB_ENTRIES) break
    blobs.delete(oldest)
  }

  return pending
}

export const fetchRemoteAudio = async (input: RequestInfo | URL): Promise<Response> => (
  new Response(await readRemoteAudioBlob(input instanceof Request ? input.url : String(input)))
)
