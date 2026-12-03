import { expect, test } from 'bun:test'
import { FreezeUploadError, uploadFreezeSegments } from './freeze-cloud-upload'

// The server allows 4 active resumable sessions per actor. A freeze with more segments queues behind that cap.
const segmentFiles = (count: number) => Array.from({ length: count }, (_, index) => ({ segmentId: `seg-${index + 1}`, file: new File([new Uint8Array([index])], `seg-${index + 1}.wav`, { type: 'audio/wav' }) }))

type UploadCall = { idempotencyKey: string; assetKind?: 'freeze'; name: string; signal?: AbortSignal }

const createUploader = (options: { fail?: string } = {}) => {
  const calls: UploadCall[] = []
  const gates = new Map<string, () => void>()
  let active = 0
  let peak = 0

  const upload = async (input: { idempotencyKey: string; assetKind?: 'freeze'; file: File; signal?: AbortSignal }) => {
    calls.push({ idempotencyKey: input.idempotencyKey, assetKind: input.assetKind, name: input.file.name, signal: input.signal })
    active += 1
    peak = Math.max(peak, active)

    try {
      await new Promise<void>((resolve, reject) => {
        gates.set(input.file.name, resolve)
        input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true })
      })

      if (input.file.name === options.fail) throw new Error('part upload failed')

      return { assetKey: `asset-of-${input.file.name}`, url: '/asset' }
    } finally {
      active -= 1
    }
  }

  return { upload, calls, gates, peak: () => peak, release: (name: string) => gates.get(name)?.() }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test('five segments with a cap of four queue: the fifth starts only when a slot frees, and nothing fails', async () => {
  const uploader = createUploader()
  const pending = uploadFreezeSegments({ projectId: 'project-1', freezeId: 'freeze-1', segments: segmentFiles(5), upload: uploader.upload })

  await settle()
  expect(uploader.calls.map((call) => call.name)).toEqual(['seg-1.wav', 'seg-2.wav', 'seg-3.wav', 'seg-4.wav'])

  uploader.release('seg-2.wav')
  await settle()
  expect(uploader.calls.map((call) => call.name)).toContain('seg-5.wav')

  for (const name of ['seg-1.wav', 'seg-3.wav', 'seg-4.wav', 'seg-5.wav']) uploader.release(name)
  const uploaded = await pending

  expect(uploader.peak()).toBe(4)
  expect(uploaded).toEqual(segmentFiles(5).map(({ segmentId, file }) => ({ segmentId, assetKey: `asset-of-${file.name}` })))
})

test('every segment is a freeze asset with a stable key, so a reload resumes the same server session', async () => {
  const uploader = createUploader()
  const pending = uploadFreezeSegments({ projectId: 'project-1', freezeId: 'freeze-1', segments: segmentFiles(2), upload: uploader.upload })

  await settle()
  uploader.release('seg-1.wav')
  uploader.release('seg-2.wav')
  await pending

  expect(uploader.calls.map((call) => [call.idempotencyKey, call.assetKind])).toEqual([['freeze-freeze-1-seg-1', 'freeze'], ['freeze-freeze-1-seg-2', 'freeze']])
})

test('a failed segment stops the queue, aborts the running uploads and reports what finished', async () => {
  const uploader = createUploader({ fail: 'seg-2.wav' })
  const pending = uploadFreezeSegments({ projectId: 'project-1', freezeId: 'freeze-1', segments: segmentFiles(6), upload: uploader.upload })

  await settle()
  uploader.release('seg-1.wav')
  await settle()
  uploader.release('seg-2.wav')

  const error = await pending.catch((reason: unknown) => reason)

  expect(error).toBeInstanceOf(FreezeUploadError)
  expect(error instanceof FreezeUploadError && error.uploaded).toEqual([{ segmentId: 'seg-1', assetKey: 'asset-of-seg-1.wav' }])
  expect(uploader.calls.some((call) => call.name === 'seg-6.wav')).toBe(false)
  expect(uploader.calls.filter((call) => call.name === 'seg-3.wav' || call.name === 'seg-4.wav').every((call) => call.signal?.aborted)).toBe(true)
})

test('an aborted freeze rejects without starting more uploads', async () => {
  const uploader = createUploader()
  const controller = new AbortController()
  const pending = uploadFreezeSegments({ projectId: 'project-1', freezeId: 'freeze-1', segments: segmentFiles(5), upload: uploader.upload, signal: controller.signal })

  await settle()
  controller.abort(new Error('cancelled'))

  expect(await pending.catch((reason: unknown) => reason)).toBeInstanceOf(FreezeUploadError)
  expect(uploader.calls).toHaveLength(4)
})
