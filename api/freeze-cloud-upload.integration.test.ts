import { afterAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { sha256 } from '@noble/hashes/sha2.js'
import { convexTest } from 'convex-test'
import { Hono } from 'hono'
import { readControlErrorV1 } from '@daw-browser/control'
import { AUDIO_EFFECT_CONTRACTS } from '@daw-browser/shared'
import { api } from '../convex/_generated/api'
import type { Id } from '../convex/_generated/dataModel'
import schema from '../convex/schema'
import type { ApiBindings } from './app-types'
import { inspectControlUploadAudioMetadata } from './control-upload-audio-metadata'
import { registerResumableUploadRoutes } from './routes/resumable-uploads'
import { createFloat32WavFile } from '../src/lib/freeze/freeze-wav-fixture'
import { FreezeUploadError, uploadFreezeSegments } from '../src/lib/freeze/freeze-cloud-upload'

// oxlint-disable anti-slop/no-unsafe-dictionary-type

// Two users, a real Convex lifecycle, the real resumable routes over an in-memory R2 bucket, and real 32-bit float WAVs
// checked by the server's MediaBunny metadata inspection.
const modules = {
  '../convex/_generated/api.ts': () => import('../convex/_generated/api'),
  '../convex/assets.ts': () => import('../convex/assets'),
  '../convex/clips.ts': () => import('../convex/clips'),
  '../convex/effects.ts': () => import('../convex/effects'),
  '../convex/projects.ts': () => import('../convex/projects'),
  '../convex/r2Deletes.ts': () => import('../convex/r2Deletes'),
  '../convex/resumableAssetUploads.ts': () => import('../convex/resumableAssetUploads'),
  '../convex/timeline.ts': () => import('../convex/timeline'),
  '../convex/trackFreezes.ts': () => import('../convex/trackFreezes'),
  '../convex/tracks.ts': () => import('../convex/tracks'),
}

const projectId = 'freeze-cloud-project'
const userA = 'freeze-user-a'
const userB = 'freeze-user-b'
const worker = { subject: 'maintenance-worker', dawWorker: true, tokenIdentifier: 'worker-freeze-cloud' }
const renderedWith = { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } }
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

const entries: Array<Record<string, unknown>> = []
const segmentReports: Array<Record<string, unknown>> = []
const facts: Record<string, unknown> = {}

afterAll(async () => {
  const directory = fileURLToPath(new URL('../acceptance-reports/track-freeze-cloud-upload/', import.meta.url))
  await mkdir(directory, { recursive: true })
  await writeFile(`${directory}cloud-upload.json`, `${JSON.stringify({ suite: 'api/freeze-cloud-upload.integration.test.ts', entries, segments: segmentReports, facts }, null, 2)}\n`)
})

type Part = { etag: string; bytes: Uint8Array }

// A minimal multipart object store: enough of R2's surface for the resumable routes.
const createBucket = (options: { failPart?: (key: string, partNumber: number) => boolean } = {}) => {
  const objects = new Map<string, Uint8Array>()
  const uploads = new Map<string, { key: string; parts: Map<number, Part> }>()
  let nextUpload = 0

  const handle = (uploadId: string) => ({
    uploadId,
    uploadPart: async (partNumber: number, value: Uint8Array) => {
      const upload = uploads.get(uploadId)

      if (!upload) throw new Error('unknown multipart upload')

      if (options.failPart?.(upload.key, partNumber)) throw new Error('R2 part upload failed')
      const etag = `etag-${uploadId}-${partNumber}`
      upload.parts.set(partNumber, { etag, bytes: value })

      return { etag }
    },
    complete: async (parts: Array<{ partNumber: number; etag: string }>) => {
      const upload = uploads.get(uploadId)

      if (!upload) throw new Error('unknown multipart upload')
      const chunks = parts.map((part) => upload.parts.get(part.partNumber)?.bytes ?? new Uint8Array())
      const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
      let offset = 0

      for (const chunk of chunks) {
        whole.set(chunk, offset)
        offset += chunk.byteLength
      }

      objects.set(upload.key, whole)
    },
    abort: async () => { uploads.delete(uploadId) },
  })

  const bucket = {
    createMultipartUpload: async (key: string) => {
      nextUpload += 1
      const uploadId = `multipart-${nextUpload}`
      uploads.set(uploadId, { key, parts: new Map() })

      return handle(uploadId)
    },
    resumeMultipartUpload: (_key: string, uploadId: string) => handle(uploadId),
    get: async (key: string, getOptions?: { range?: { offset: number; length: number } }) => {
      const bytes = objects.get(key)

      if (!bytes) return null
      const slice = getOptions?.range ? bytes.slice(getOptions.range.offset, getOptions.range.offset + getOptions.range.length) : bytes

      return { size: bytes.byteLength, body: new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(slice); controller.close() } }) }
    },
    head: async (key: string) => objects.has(key) ? { size: objects.get(key)?.byteLength ?? 0 } : null,
    delete: async (key: string) => { objects.delete(key) },
  }

  return { bucket, objects, uploads }
}

const setup = async (bucketOptions: Parameters<typeof createBucket>[0] = {}) => {
  const t = convexTest(schema, modules)
  const a = t.withIdentity({ subject: userA })
  const b = t.withIdentity({ subject: userB })
  await a.mutation(api.projects.createOwnedRoom, { projectId })
  await t.run((ctx) => ctx.db.insert('ownerships', { projectId, ownerUserId: userB, role: 'editor' }))

  const track = async (name: string, index: number, clipStarts: number[]) => t.run(async (ctx) => {
    const id = await ctx.db.insert('tracks', { projectId, name, index, kind: 'audio' })
    await ctx.db.insert('mixerChannels', { projectId, trackId: id, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: userA, trackId: id })

    for (const startSec of clipStarts) {
      const clipId = await ctx.db.insert('clips', { projectId, trackId: id, startSec, duration: 10, sourceAssetKey: 'source', sourceKind: 'upload', sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2 })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: userA, clipId })
    }

    return id
  })

  const frozen = await track('Frozen', 0, [0, 20, 40, 60, 80])
  const failing = await track('Failing', 1, [0, 20])

  for (const trackId of [frozen, failing]) {
    await a.mutation(api.effects.serverSetProcessorParams, { projectId, trackId, effect: 'gate', instanceId: `gate-${trackId}`, params: AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams() })
  }

  const store = createBucket(bucketOptions)

  const uploadApp = (actor: ReturnType<typeof t.withIdentity>) => {
    const app = new Hono<ApiBindings>()

    registerResumableUploadRoutes(app, {
      requireProjectRoleContext: async () => ({ user: { id: userA }, convex: actor }),
      createWorkerConvexClient: async () => t.withIdentity(worker),
      bucket: () => store.bucket,
      inspectR2Metadata: async ({ bucket, key, declaredMimeType }) => {
        const object = await bucket.get(key)

        if (!object) throw new Error('missing object')

        return await inspectControlUploadAudioMetadata({ file: new File([await new Response(object.body).arrayBuffer()], 'object.wav'), declaredMimeType })
      },
    })

    return (input: RequestInfo | URL, init?: RequestInit) => app.request(String(input), init)
  }

  return { t, a, b, frozen, failing, store, fetchAs: uploadApp(a) }
}

const clipWindows = async (t: Awaited<ReturnType<typeof setup>>['t'], trackId: Id<'tracks'>) => (
  (await t.run((ctx) => ctx.db.query('clips').withIndex('by_track', (query) => query.eq('trackId', trackId)).collect()))
    .sort((left, right) => left.startSec - right.startSec)
    .map((row, index) => ({ clipKey: row.historyRef ?? String(row._id), windowId: `w-${index + 1}` }))
)

const refusal = async <Result>(run: () => Promise<Result>) => {
  try {
    await run()
  } catch (error) {
    return readControlErrorV1(error)
  }

  return undefined
}

test('a begins, b is refused, a uploads real f32 WAVs through the queue, commits, and b reads the frozen row and its assets', async () => {
  const world = await setup()
  const { t, a, b, frozen, store } = world
  const revisionAtStart = (await t.run((ctx) => ctx.db.query('projects').first()))?.revision

  const lease = await a.mutation(api.trackFreezes.begin, { projectId, trackId: String(frozen), freezeId: 'freeze-e2e', renderedBpm: 120, renderedWith })
  facts.lease = { leaseMs: lease.leaseExpiresAt - Date.now(), lockedInputsFingerprint: lease.lockedInputsFingerprint, clipsFingerprint: lease.clipsFingerprint }

  const second = await refusal(() => b.mutation(api.trackFreezes.begin, { projectId, trackId: String(frozen), freezeId: 'freeze-b', renderedBpm: 120, renderedWith }))
  const deviceEdit = await refusal(() => b.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: 'track', trackId: frozen, effect: 'gate', instanceId: `gate-${frozen}` }))
  entries.push({ step: 'b begin while a renders', outcome: 'refused', code: second?.code, message: second?.message }, { step: 'b device edit while a renders', outcome: 'refused', code: deviceEdit?.code, message: deviceEdit?.message })
  expect(second).toMatchObject({ code: 'validation' })
  expect(deviceEdit).toMatchObject({ code: 'validation', message: expect.stringMatching(/frozen/i) })

  // Five segments with a per-actor cap of four: the first is a 2-part file, the rest are short.
  const files = [
    await createFloat32WavFile({ name: 'segment-1.wav', frames: 48_000 * 22, seed: 1 }),
    ...await Promise.all([2, 3, 4, 5].map((index) => createFloat32WavFile({ name: `segment-${index}.wav`, frames: 48_000, seed: index }))),
  ]

  let active = 0
  let peak = 0
  const started: string[] = []

  const countingFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const isStart = url === '/api/resumable-uploads'

    if (isStart) {
      active += 1
      peak = Math.max(peak, active)
      started.push(url)
    }

    const response = await world.fetchAs(input, init)

    if (url.endsWith('/complete') && response.status === 201) active -= 1

    return response
  }

  const uploaded = await uploadFreezeSegments({
    projectId, freezeId: 'freeze-e2e', fetch: countingFetch,
    segments: files.map((file, index) => ({ segmentId: `seg-${index + 1}`, file })),
  })

  facts.queue = { segments: files.length, sessionStarts: started.length, peakConcurrentSessions: peak, perActorCap: 4 }
  expect(peak).toBeLessThanOrEqual(4)
  expect(uploaded).toHaveLength(5)

  const samples = await t.run((ctx) => ctx.db.query('samples').collect())
  const sampleOf = (assetKey: string) => samples.find((sample) => sample.assetKey === assetKey)

  const segments = []

  for (const [index, file] of files.entries()) {
    const stored = uploaded[index]
    const sample = stored && sampleOf(stored.assetKey)
    const localHash = hex(sha256(new Uint8Array(await file.arrayBuffer())))
    const objectBytes = sample ? store.objects.get(sample.r2Key) : undefined

    expect(sample).toMatchObject({ sourceKind: 'freeze', mimeType: 'audio/wav', sampleRate: 48_000, channelCount: 2, contentSha256: localHash, ownerUserId: userA })
    expect(objectBytes && hex(sha256(objectBytes))).toBe(localHash)
    segments.push({ id: `seg-${index + 1}`, assetKey: stored?.assetKey ?? '', startSec: index * 20, durationSec: sample?.duration ?? 0, sampleRate: 48_000, channelCount: 2 as const })
    segmentReports.push({ segment: `seg-${index + 1}`, bytes: file.size, sourceKind: sample?.sourceKind, localSha256: localHash, r2Sha256: objectBytes && hex(sha256(objectBytes)), durationSec: sample?.duration, sampleRate: sample?.sampleRate, channelCount: sample?.channelCount })
  }

  const committed = await a.mutation(api.trackFreezes.commit, {
    projectId, trackId: String(frozen), freezeId: 'freeze-e2e', segments,
    windows: segments.map((segment, index) => ({ id: `w-${index + 1}`, segmentId: segment.id, contentOriginFileSec: 0, bodyEndFileSec: 10, tailEndFileSec: 12 })),
    clipWindows: await clipWindows(t, frozen),
  })

  expect(committed).toEqual({ status: 'committed' })
  expect((await t.run((ctx) => ctx.db.query('projects').first()))?.revision).toBeGreaterThan(revisionAtStart ?? 0)

  // b reads the frozen row, resolves each segment asset, and fetches the object bytes.
  const view = await b.query(api.timeline.fullView, { projectId })
  const row = view.trackFreezes.find((entry) => entry.trackId === frozen)
  expect(row).toMatchObject({ state: 'frozen', freezeId: 'freeze-e2e' })
  expect(row?.segments).toHaveLength(5)

  const fetchedByB = []

  for (const segment of row?.segments ?? []) {
    const locator = await b.query(api.assets.getContentLocator, { projectId, assetKey: segment.assetKey })
    const bytes = locator && store.objects.get(locator.r2Key)
    fetchedByB.push({ segment: segment.id, sha256: bytes && hex(sha256(bytes)), mimeType: locator?.mimeType })
  }

  expect(fetchedByB.map((entry) => entry.sha256)).toEqual(segmentReports.map((entry) => entry.r2Sha256))
  facts.collaboratorRead = { state: row?.state, freezeId: row?.freezeId, segments: fetchedByB }
  entries.push({ step: 'a commit', outcome: 'committed' }, { step: 'b reads frozen row and fetches every segment asset', outcome: 'matched hashes' })

  const afterCommit = await refusal(() => b.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: 'track', trackId: frozen, effect: 'gate', instanceId: `gate-${frozen}` }))
  entries.push({ step: 'b device edit on the frozen track', outcome: 'refused', code: afterCommit?.code, message: afterCommit?.message })
  expect(afterCommit).toMatchObject({ code: 'validation' })
}, 60_000)

test('an upload that fails halfway: cancel deletes the render, queues R2 deletes for what finished, and the half upload expires through the existing path', async () => {
  const world = await setup({ failPart: (key, partNumber) => key.includes('segment-2') && partNumber === 2 })
  const { t, a, failing, store } = world

  await a.mutation(api.trackFreezes.begin, { projectId, trackId: String(failing), freezeId: 'freeze-fail', renderedBpm: 120, renderedWith })

  const first = await createFloat32WavFile({ name: 'segment-1.wav', frames: 48_000, seed: 1 })
  const second = await createFloat32WavFile({ name: 'segment-2.wav', frames: 48_000 * 22, seed: 2 })

  const finished = await uploadFreezeSegments({ projectId, freezeId: 'freeze-fail', fetch: world.fetchAs, segments: [{ segmentId: 'seg-1', file: first }] })
  await expect(uploadFreezeSegments({ projectId, freezeId: 'freeze-fail', fetch: world.fetchAs, segments: [{ segmentId: 'seg-2', file: second }] })).rejects.toBeInstanceOf(FreezeUploadError)

  const session = await t.run((ctx) => ctx.db.query('assetUploadSessions').collect())
  const half = session.find((entry) => entry.name === 'segment-2.wav')
  expect(half).toMatchObject({ status: 'uploading', acceptedBytes: 8 * 1024 * 1024 })

  const cancelled = await a.mutation(api.trackFreezes.cancel, { projectId, trackId: String(failing), freezeId: 'freeze-fail', assetKeys: finished.map((entry) => entry.assetKey) })
  expect(cancelled).toEqual({ cancelled: true, deletedAssets: 1 })

  const afterCancel = await t.run(async (ctx) => ({ freezes: await ctx.db.query('trackFreezes').collect(), samples: await ctx.db.query('samples').collect(), r2: await ctx.db.query('r2DeleteQueue').collect() }))
  expect(afterCancel.freezes).toEqual([])
  expect(afterCancel.samples).toEqual([])
  expect(afterCancel.r2.map((row) => row.kind)).toEqual(['sample'])

  const expired = await t.withIdentity(worker).mutation(api.resumableAssetUploads.expireResumableSessions, { now: Date.now() + 365 * 24 * 60 * 60 * 1000, limit: 10 })
  const queued = await t.run((ctx) => ctx.db.query('r2DeleteQueue').collect())

  expect(expired.expired).toBe(1)
  expect(queued.map((row) => row.kind).sort()).toEqual(['multipart-abort', 'sample', 'sample'])
  expect(store.objects.size).toBe(1)

  // Edits flow again on the track once the render is cancelled.
  expect(await refusal(() => world.b.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: 'track', trackId: failing, effect: 'gate', instanceId: `gate-${failing}` }))).toBeUndefined()

  facts.halfwayFailure = {
    finishedSegmentsDeletedByCancel: cancelled.deletedAssets, halfUploadAcceptedBytes: half?.acceptedBytes,
    r2DeleteQueueAfterCancel: afterCancel.r2.map((row) => row.kind), r2DeleteQueueAfterSessionExpiry: queued.map((row) => row.kind).sort(),
  }
  entries.push({ step: 'upload fails on part 2, cancel, expire sessions', outcome: 'row deleted, r2 deletes queued' })
}, 60_000)
