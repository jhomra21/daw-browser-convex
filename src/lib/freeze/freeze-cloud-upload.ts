import { resumableUploadLimitsV1 } from '@daw-browser/control'
import { uploadAudioFile } from '~/lib/resumable-audio-uploader'

export type FreezeSegmentFile = { segmentId: string; file: File }

export type UploadedFreezeSegment = { segmentId: string; assetKey: string }

/** A failed or aborted freeze upload. `uploaded` lists the segments already stored, so the caller can cancel the freeze and have them deleted. */
export class FreezeUploadError extends Error {
  readonly uploaded: readonly UploadedFreezeSegment[]

  constructor(uploaded: readonly UploadedFreezeSegment[], cause: unknown) {
    super('Freeze upload failed.', { cause })
    this.name = 'FreezeUploadError'
    this.uploaded = uploaded
  }
}

// The key is stable per freeze and segment, so a reload resumes the server session instead of starting another.
const idempotencyKey = (freezeId: string, segmentId: string) => `freeze-${freezeId}-${segmentId}`.replace(/[^A-Za-z0-9._~-]/g, '_')

/**
 * Uploads one spooled WAV per segment as 'freeze' assets. At most the per-actor session cap run at once and the
 * rest wait for a free slot. The first failure aborts the uploads still running and starts no more.
 */
export const uploadFreezeSegments = async (input: {
  projectId: string
  freezeId: string
  segments: readonly FreezeSegmentFile[]
  fetch?: Parameters<typeof uploadAudioFile>[0]['fetch']
  signal?: AbortSignal
  upload?: (request: Parameters<typeof uploadAudioFile>[0]) => Promise<{ assetKey: string }>
}): Promise<UploadedFreezeSegment[]> => {
  const upload = input.upload ?? uploadAudioFile
  const stop = new AbortController()
  const forwardAbort = () => stop.abort(input.signal?.reason)
  const uploaded = new Map<string, UploadedFreezeSegment>()
  let next = 0
  let failure: { cause: unknown } | undefined

  if (input.signal?.aborted) forwardAbort()
  else input.signal?.addEventListener('abort', forwardAbort, { once: true })

  const worker = async () => {
    while (!stop.signal.aborted && next < input.segments.length) {
      const segment = input.segments[next]
      next += 1

      if (!segment) return

      try {
        const result = await upload({
          projectId: input.projectId,
          idempotencyKey: idempotencyKey(input.freezeId, segment.segmentId),
          assetKey: segment.segmentId,
          file: segment.file,
          assetKind: 'freeze',
          fetch: input.fetch,
          signal: stop.signal,
        })

        uploaded.set(segment.segmentId, { segmentId: segment.segmentId, assetKey: result.assetKey })
      } catch (cause) {
        failure ??= { cause }
        stop.abort(cause)
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(resumableUploadLimitsV1.maxActiveSessionsPerActor, input.segments.length) }, worker))
  } finally {
    input.signal?.removeEventListener('abort', forwardAbort)
  }

  const stored = input.segments.flatMap((segment) => uploaded.get(segment.segmentId) ?? [])

  if (failure) throw new FreezeUploadError(stored, failure.cause)

  if (stop.signal.aborted) throw new FreezeUploadError(stored, stop.signal.reason)

  return stored
}
