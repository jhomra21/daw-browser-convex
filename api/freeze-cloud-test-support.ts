import type { convexTest } from 'convex-test'
import { Hono } from 'hono'
import type { ApiBindings } from './app-types'
import { inspectControlUploadAudioMetadata } from './control-upload-audio-metadata'
import { registerResumableUploadRoutes } from './routes/resumable-uploads'

// The Convex functions, the resumable upload routes and an in-memory R2 bucket that a freeze test runs against.
export const modules = {
  '../convex/_generated/api.ts': () => import('../convex/_generated/api'),
  '../convex/assets.ts': () => import('../convex/assets'),
  '../convex/clips.ts': () => import('../convex/clips'),
  '../convex/control.ts': () => import('../convex/control'),
  '../convex/effects.ts': () => import('../convex/effects'),
  '../convex/projects.ts': () => import('../convex/projects'),
  '../convex/r2Deletes.ts': () => import('../convex/r2Deletes'),
  '../convex/resumableAssetUploads.ts': () => import('../convex/resumableAssetUploads'),
  '../convex/timeline.ts': () => import('../convex/timeline'),
  '../convex/trackFreezes.ts': () => import('../convex/trackFreezes'),
  '../convex/tracks.ts': () => import('../convex/tracks'),
}

type Part = { etag: string; bytes: Uint8Array }

// A minimal multipart object store: enough of R2's surface for the resumable routes.
export const createBucket = (options: { failPart?: (key: string, partNumber: number) => boolean } = {}) => {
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

export const worker = { subject: 'maintenance-worker', dawWorker: true, tokenIdentifier: 'worker-freeze-cloud' }

/** The real resumable routes for one actor, as a fetch function an upload can call. */
export const createUploadFetch = (input: {
  t: ReturnType<typeof convexTest>
  actor: ReturnType<ReturnType<typeof convexTest>['withIdentity']>
  userId: string
  store: ReturnType<typeof createBucket>
}) => {
  const app = new Hono<ApiBindings>()

  registerResumableUploadRoutes(app, {
    // convex-test's client matches ConvexHttpClient at runtime but not in its generic signatures; a cast is the only other way.
    // @ts-expect-error
    requireProjectRoleContext: async () => ({ user: { id: input.userId }, convex: input.actor }),
    // @ts-expect-error
    createWorkerConvexClient: async () => input.t.withIdentity(worker),
    bucket: () => input.store.bucket,
    inspectR2Metadata: async ({ bucket, key, declaredMimeType }) => {
      const object = await bucket.get(key)

      if (!object) throw new Error('missing object')

      return await inspectControlUploadAudioMetadata({ file: new File([await new Response(object.body).arrayBuffer()], 'object.wav'), declaredMimeType })
    },
  })

  return (request: RequestInfo | URL, init?: RequestInit) => app.request(String(request), init)
}
