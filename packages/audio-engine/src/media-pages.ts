import { sha256 } from '@noble/hashes/sha2.js'
import {
  requirePcmRange,
  validateAudioPcmSourceMetadata,
  createAudioBufferPcmSourceDescriptor,
  defaultDecodedAudioPageFrames,
  getAudioBufferSessionIdentity,
  type AudioPcmSourceDescriptor,
  type DecodedAudioPage,
  type RemoteMediaOperation,
} from '@daw-browser/shared'
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, MP3, OGG, UrlSource, type InputFormat } from 'mediabunny'
import { yieldToEventLoop } from './event-loop-yield'
import { readGaplessWindow, type GaplessWindow } from './gapless-window'

const sourceCacheBytes = 8 * 1024 * 1024

export { defaultDecodedAudioPageFrames }

export { getAudioBufferSessionIdentity }

/** Per-range deadline for remote requests, including stalled headers or bodies. */
const defaultRemoteMediaRequestTimeoutMs = 120_000

/** Total deadline shared by all range requests for one decode operation. */
export const defaultRemoteMediaOperationDeadlineMs = 120_000

/** Maximum response bytes that one decode operation may transfer. */
export const defaultRemoteMediaMaximumBytes = 512 * 1024 * 1024

/** Finite retry count keeps a reachable but failing remote source bounded. */
export const defaultRemoteMediaMaxRetries = 3

export type DecodeAudioPageSource = Blob | string | URL | Request

const hex = (bytes: Uint8Array) => Array.from(
  bytes,
  (byte) => byte.toString(16).padStart(2, '0'),
).join('')

export const sha256File = async (
  file: File,
  signal?: AbortSignal,
  yieldControl: () => Promise<void> = yieldToEventLoop,
): Promise<string> => {
  const hash = sha256.create()
  // About 0.4 ms of hashing per slice: queued native publication replies run between slices, not after a stream chunk.
  const sliceBytes = 64 * 1024

  for await (const chunk of file.stream()) {
    for (let offset = 0; offset < chunk.byteLength; offset += sliceBytes) {
      signal?.throwIfAborted()
      hash.update(chunk.subarray(offset, offset + sliceBytes))
      await yieldControl()
    }
  }

  signal?.throwIfAborted()

  return hex(hash.digest())
}

/** Holds one source's gapless window so every read of its pages shares a single set of range requests. */
export type GaplessMemo = { window?: Promise<GaplessWindow | undefined> }

export type DecodeAudioPagesOptions = {
  startSec?: number
  endSec?: number
  startFrame?: number
  endFrame?: number
  pageFrames?: number
  signal?: AbortSignal
  remoteRequestTimeoutMs?: number
  remoteOperationDeadlineMs?: number
  remoteMaximumBytes?: number
  remoteMaxRetries?: number
  fetchFn?: typeof fetch
  remoteOperation?: RemoteMediaOperation
  gaplessMemo?: GaplessMemo
}

const validPageFrames = (value: number) => Number.isSafeInteger(value) && value > 0
const validFrameBound = (value: number) => Number.isSafeInteger(value) && value >= 0

export const createRemoteMediaOperation = (
  operationDeadlineMs: number,
  maximumBytes: number,
  maxRetries: number,
): RemoteMediaOperation => {
  const controller = new AbortController()
  const startedAt = Date.now()
  let transferredBytes = 0
  let retryAttempts = 0
  let retryDelayMs = 0
  const deadline = setTimeout(() => controller.abort(new DOMException('Remote media operation timed out.', 'TimeoutError')), operationDeadlineMs)

  const abort = (reason?: Error | DOMException) => {
    clearTimeout(deadline)
    controller.abort(reason)
  }

  return {
    signal: controller.signal,
    maximumBytes,
    transferredBytes: () => transferredBytes,
    retryAttempts: () => retryAttempts,
    remainingMs: () => Math.max(0, operationDeadlineMs - (Date.now() - startedAt)),
    abort,
    dispose: () => clearTimeout(deadline),
    takeRetryDelay: () => {
      const delay = retryDelayMs
      retryDelayMs = 0

      return delay
    },
    consumeRetry: () => {
      if (retryAttempts >= maxRetries) return false
      retryAttempts += 1
      retryDelayMs = Math.min(2 ** Math.max(0, retryAttempts - 1), 16) * 1_000

      return true
    },
    addBytes: (value) => { transferredBytes += value },
  }
}

const validatePage = (
  page: DecodedAudioPage,
  metadata: Pick<AudioPcmSourceDescriptor, 'sampleRate' | 'channelCount'>,
  expectedStartFrame: number,
) => {
  if (
    page.startFrame !== expectedStartFrame
    || page.frameCount <= 0
    || page.sampleRate !== metadata.sampleRate
    || page.channelCount !== metadata.channelCount
    || page.planes.length !== metadata.channelCount
    || page.planes.some((plane) => plane.length !== page.frameCount)
  ) throw new Error('Decoded audio page metadata or coverage is invalid.')
}

const isAudioBufferSource = (
  source: AudioBuffer | DecodeAudioPageSource,
): source is AudioBuffer => typeof source === 'object'
  && source !== null
  && 'copyFromChannel' in source
  && typeof source.copyFromChannel === 'function'

export const createAudioPcmSourceDescriptor = (input: {
  identity: string
  contentHash?: string
  contentHashVerified?: boolean
  persistable?: boolean
  durationSec: number
  frameCount: number
  sampleRate: number
  channelCount: number
  source: AudioBuffer | DecodeAudioPageSource
  pageFrames?: number
  fetchFn?: typeof fetch
}): AudioPcmSourceDescriptor => {
  validateAudioPcmSourceMetadata(input)
  const pageFrames = input.pageFrames ?? defaultDecodedAudioPageFrames

  if (!validPageFrames(pageFrames) || pageFrames > defaultDecodedAudioPageFrames) {
    throw new Error(`Audio source page size must be at most ${defaultDecodedAudioPageFrames} frames.`)
  }

  if (isAudioBufferSource(input.source)) {
    const buffer = input.source

    if (
      buffer.length !== input.frameCount
      || buffer.sampleRate !== input.sampleRate
      || buffer.numberOfChannels !== input.channelCount
    ) throw new Error('Audio source buffer metadata does not match its descriptor.')

    return createAudioBufferPcmSourceDescriptor({
      identity: input.identity,
      contentHash: input.contentHash,
      contentHashVerified: input.contentHashVerified,
      persistable: input.persistable,
      length: buffer.length,
      sampleRate: buffer.sampleRate,
      numberOfChannels: buffer.numberOfChannels,
      pageFrames,
      copyFromChannel: (destination, channelNumber, bufferOffset) => (
        buffer.copyFromChannel(destination, channelNumber, bufferOffset)
      ),
    })
  }

  const source = input.source
  const gaplessMemo: GaplessMemo = {}
  const contentHashVerified = source instanceof Blob && input.contentHashVerified === true

  return {
    identity: input.identity,
    contentHash: contentHashVerified ? input.contentHash : undefined,
    contentHashVerified,
    persistable: input.persistable === true && contentHashVerified,
    durationSec: input.durationSec,
    frameCount: input.frameCount,
    sampleRate: input.sampleRate,
    channelCount: input.channelCount,
    readPages: async function* (options = {}) {
      const requestedStartFrame = options.startFrame ?? (options.startSec === undefined
        ? 0
        : Math.ceil(options.startSec * input.sampleRate))

      const requestedEndFrame = options.endFrame ?? (options.endSec === undefined
        ? input.frameCount
        : Math.ceil(options.endSec * input.sampleRate))

      const range = requirePcmRange(requestedStartFrame, requestedEndFrame, input.frameCount)
      let expectedStartFrame = range.startFrame

      for await (const page of decodeAudioPages(source, {
        ...options,
        startSec: range.startFrame / input.sampleRate,
        endSec: range.endFrame / input.sampleRate,
        startFrame: range.startFrame,
        endFrame: range.endFrame,
        pageFrames,
        fetchFn: input.fetchFn,
        remoteOperation: options.remoteOperation,
        gaplessMemo,
      })) {
        validatePage(page, input, expectedStartFrame)
        expectedStartFrame += page.frameCount
        yield page
      }

      if (expectedStartFrame !== range.endFrame) throw new Error('Decoded audio pages do not cover the requested range exactly.')
    },
  }
}

export const decodedSampleStartFrame = (
  timestamp: number,
  firstTimestamp: number,
  sampleRate: number,
) => Math.round((timestamp - firstTimestamp) * sampleRate)

const validTimeout = (value: number) => Number.isSafeInteger(value) && value > 0
const validRetries = (value: number) => Number.isSafeInteger(value) && value >= 0

const createDeadlineFetch = (
  fetchFn: typeof fetch,
  timeoutMs: number,
  operation: RemoteMediaOperation,
): typeof fetch => {
  const fetchWithDeadline: typeof fetch = Object.assign(
  async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const controller = new AbortController()
    const upstream = init.signal
    const abort = () => controller.abort(upstream?.reason ?? operation.signal.reason)
    const operationAbort = () => controller.abort(operation.signal.reason)

    if (upstream?.aborted || operation.signal.aborted) abort()
    else {
      upstream?.addEventListener('abort', abort, { once: true })
      operation.signal.addEventListener('abort', operationAbort, { once: true })
    }

    // This timer is a bounded per-request deadline and is always cleared when the fetch settles.
    let finished = false

    if (operation.remainingMs() <= 0) {
      upstream?.removeEventListener('abort', abort)
      operation.signal.removeEventListener('abort', operationAbort)
      throw new DOMException('Remote media operation timed out.', 'TimeoutError')
    }

    const retryDelayMs = operation.takeRetryDelay()

    if (retryDelayMs > 0) {
      try {
        await new Promise<void>((resolve, reject) => {
          // Retry backoff is abortable and bounded by the shared operation deadline.
          const timeout = setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort)
            resolve()
          }, Math.min(retryDelayMs, operation.remainingMs()))

          const onAbort = () => {
            clearTimeout(timeout)
            controller.signal.removeEventListener('abort', onAbort)
            reject(controller.signal.reason ?? new DOMException('Remote media request aborted.', 'AbortError'))
          }

          controller.signal.addEventListener('abort', onAbort, { once: true })

          if (controller.signal.aborted) onAbort()
        })
      } catch (error) {
        upstream?.removeEventListener('abort', abort)
        operation.signal.removeEventListener('abort', operationAbort)
        throw error
      }
    }

    const remainingMs = Math.min(timeoutMs, operation.remainingMs())

    if (remainingMs <= 0) throw new DOMException('Remote media operation timed out.', 'TimeoutError')
    const timeout = setTimeout(() => controller.abort(new DOMException('Remote media request timed out.', 'TimeoutError')), remainingMs)

    const cleanup = () => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      upstream?.removeEventListener('abort', abort)
      operation.signal.removeEventListener('abort', operationAbort)
    }

    try {
      let request: Promise<Response>

      try {
        request = fetchFn(input, { ...init, signal: controller.signal })
      } catch (cause) {
        cleanup()
        throw cause
      }

      const response = await new Promise<Response>((resolve, reject) => {
        let settled = false

        const finish = (callback: () => void) => {
          if (settled) return
          settled = true
          callback()
        }

        request.then(
          (response) => finish(() => resolve(response)),
          (cause) => finish(() => reject(cause)),
        )
        controller.signal.addEventListener('abort', () => {
          const reason = controller.signal.reason
          finish(() => reject(reason instanceof Error ? reason : new DOMException('Remote media request aborted.', 'AbortError')))
        }, { once: true })
      }).catch((cause) => {
        cleanup()
        throw cause
      })

      if (!response.body) {
        cleanup()

        return response
      }

      const reader = response.body.getReader()

      const stream = new ReadableStream<Uint8Array>({
        async pull(streamController) {
          try {
            const next = await reader.read()

            if (next.done) {
              cleanup()
              streamController.close()
            } else {
              const nextBytes = operation.transferredBytes() + next.value.byteLength

              if (nextBytes > operation.maximumBytes) {
                await reader.cancel()
                cleanup()
                streamController.error(new Error('Remote media transfer exceeded its byte budget.'))

                return
              }

              operation.addBytes(next.value.byteLength)
              streamController.enqueue(next.value)
            }
          } catch (error) {
            cleanup()
            streamController.error(error)
          }
        },
        async cancel(reason) {
          cleanup()
          await reader.cancel(reason)
        },
      })

      controller.signal.addEventListener('abort', () => {
        cleanup()
        void reader.cancel(controller.signal.reason).catch(() => undefined)
      }, { once: true })

      const wrapped = new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })

      Object.defineProperty(wrapped, 'url', { value: response.url })
      Object.defineProperty(wrapped, 'redirected', { value: response.redirected })

      return wrapped
    } finally {
      if (controller.signal.aborted) cleanup()
    }
  },
  { preconnect: fetchFn.preconnect },
  )

  return fetchWithDeadline
}

const createInputSource = (source: DecodeAudioPageSource, options: DecodeAudioPagesOptions) => {
  if (source instanceof Blob) return new BlobSource(source, { maxCacheSize: sourceCacheBytes })
  const timeoutMs = options.remoteRequestTimeoutMs ?? defaultRemoteMediaRequestTimeoutMs
  const operationDeadlineMs = options.remoteOperationDeadlineMs ?? defaultRemoteMediaOperationDeadlineMs
  const maximumBytes = options.remoteMaximumBytes ?? defaultRemoteMediaMaximumBytes
  const maxRetries = options.remoteMaxRetries ?? defaultRemoteMediaMaxRetries

  if (!validTimeout(timeoutMs)) throw new Error('Remote media request timeout is invalid.')

  if (!validTimeout(operationDeadlineMs)) throw new Error('Remote media operation deadline is invalid.')

  if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0) throw new Error('Remote media byte budget is invalid.')

  if (!validRetries(maxRetries)) throw new Error('Remote media retry count is invalid.')
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const operation = options.remoteOperation ?? createRemoteMediaOperation(operationDeadlineMs, maximumBytes, maxRetries)

  return new UrlSource(source, {
    maxCacheSize: sourceCacheBytes,
    parallelism: 1,
    fetchFn: createDeadlineFetch(fetchFn, timeoutMs, operation),
    getRetryDelay: () => operation.consumeRetry() ? 0 : null,
  })
}

class RangeUnsupportedError extends Error {
  constructor() {
    super('Remote audio source does not support range reads.')
  }
}

const createRangeReader = (
  source: DecodeAudioPageSource,
  options: DecodeAudioPagesOptions,
  operation: RemoteMediaOperation | undefined,
) => async (start: number, end: number) => {
  if (source instanceof Blob) return new Uint8Array(await source.slice(start, end).arrayBuffer())

  if (!operation) throw new Error('Remote media reads need an operation.')

  const fetchFn = createDeadlineFetch(
    options.fetchFn ?? globalThis.fetch,
    options.remoteRequestTimeoutMs ?? defaultRemoteMediaRequestTimeoutMs,
    operation,
  )

  const headers = new Headers(source instanceof Request ? source.headers : undefined)
  headers.set('Range', `bytes=${start}-${end - 1}`)

  const response = await (source instanceof Request
    ? fetchFn(new Request(source, { headers, signal: options.signal }))
    : fetchFn(source, { headers, signal: options.signal }))

  if (response.status !== 206) {
    void response.body?.cancel()
    throw new RangeUnsupportedError()
  }

  return new Uint8Array(await response.arrayBuffer())
}

/** Container frames the platform decoder keeps; only the listed formats carry encoder delay or padding data. */
const readInputGaplessWindow = async (
  input: Input,
  formats: readonly InputFormat[],
  sampleRate: number,
  read: (start: number, end: number) => Promise<Uint8Array>,
  memo?: GaplessMemo,
) => {
  if (!formats.includes(await input.getFormat())) return undefined

  // Mediabunny streams a server that answers a range request with 200, so such a source has no window rather than failing.
  const readWindow = async () => {
    try {
      return await readGaplessWindow({ size: await input.source.getSize(), sampleRate, read })
    } catch (error) {
      if (error instanceof RangeUnsupportedError) return undefined
      throw error
    }
  }

  if (!memo) return readWindow()

  // A read that joined another's pending window reads its own when that one fails: the other read's abort or timeout is not this one's.
  if (memo.window) return memo.window.catch(readWindow)

  const window = readWindow()
  memo.window = window
  // A failed read (abort, timeout) is not remembered, so the next read tries again.
  window.catch(() => { memo.window = undefined })

  return window
}

export const inspectAudioSourceMetadata = async (
  source: DecodeAudioPageSource,
  options: Omit<DecodeAudioPagesOptions, 'startSec' | 'endSec' | 'startFrame' | 'endFrame' | 'pageFrames'> = {},
) => {
  const remoteOperation = options.remoteOperation ?? (
    source instanceof Blob
      ? undefined
      : createRemoteMediaOperation(
        options.remoteOperationDeadlineMs ?? defaultRemoteMediaOperationDeadlineMs,
        options.remoteMaximumBytes ?? defaultRemoteMediaMaximumBytes,
        options.remoteMaxRetries ?? defaultRemoteMediaMaxRetries,
      )
  )

  const input = new Input({
    source: createInputSource(source, { ...options, remoteOperation }),
    formats: ALL_FORMATS,
  })

  const abortInput = () => input.dispose()
  const abortOperation = () => remoteOperation?.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', abortInput, { once: true })
  options.signal?.addEventListener('abort', abortOperation, { once: true })

  try {
    options.signal?.throwIfAborted()

    if (!(await input.canRead())) throw new Error('Audio source has an unsupported or unrecognizable format.')
    const track = await input.getPrimaryAudioTrack()

    if (!track) throw new Error('Audio source does not contain an audio track.')
    const sampleRate = await track.getSampleRate()
    const channelCount = await track.getNumberOfChannels()

    const gapless = await readInputGaplessWindow(
      input,
      [MP3, OGG],
      sampleRate,
      createRangeReader(source, options, remoteOperation),
    )

    const durationSec = gapless ? gapless.frameCount / sampleRate : await track.getDurationFromMetadata()

    if (!Number.isFinite(sampleRate) || sampleRate <= 0
      || !Number.isSafeInteger(channelCount) || channelCount <= 0) {
      throw new Error('Audio source track metadata is invalid.')
    }

    return { durationSec: durationSec ?? undefined, sampleRate, channelCount }
  } finally {
    options.signal?.removeEventListener('abort', abortInput)
    options.signal?.removeEventListener('abort', abortOperation)
    input.dispose()

    if (!options.remoteOperation) remoteOperation?.dispose()
  }
}

export async function* decodeAudioPages(
  source: DecodeAudioPageSource,
  options: DecodeAudioPagesOptions = {},
): AsyncGenerator<DecodedAudioPage> {
  const pageFrames = options.pageFrames ?? defaultDecodedAudioPageFrames

  if (!validPageFrames(pageFrames) || pageFrames > defaultDecodedAudioPageFrames) {
    throw new Error(`Decoded audio page size must be at most ${defaultDecodedAudioPageFrames} frames.`)
  }

  if (options.startSec !== undefined && !Number.isFinite(options.startSec)) {
    throw new Error('Decoded audio start time is invalid.')
  }

  if (options.endSec !== undefined && (
    !Number.isFinite(options.endSec)
    || (options.startSec !== undefined && options.endSec <= options.startSec)
  )) {
    throw new Error('Decoded audio end time is invalid.')
  }

  if (options.startFrame !== undefined && !validFrameBound(options.startFrame)) {
    throw new Error('Decoded audio start frame is invalid.')
  }

  if (options.endFrame !== undefined && (
    !validFrameBound(options.endFrame)
    || (options.startFrame !== undefined && options.endFrame <= options.startFrame)
  )) {
    throw new Error('Decoded audio end frame is invalid.')
  }

  const ownedRemoteOperation = options.remoteOperation ?? (
    source instanceof Blob
      ? undefined
      : createRemoteMediaOperation(
        options.remoteOperationDeadlineMs ?? defaultRemoteMediaOperationDeadlineMs,
        options.remoteMaximumBytes ?? defaultRemoteMediaMaximumBytes,
        options.remoteMaxRetries ?? defaultRemoteMediaMaxRetries,
      )
  )

  const input = new Input({
    source: createInputSource(source, { ...options, remoteOperation: ownedRemoteOperation }),
    formats: ALL_FORMATS,
  })

  let disposed = false

  const disposeInput = () => {
    if (disposed) return
    disposed = true
    input.dispose()
  }

  const abortInput = () => disposeInput()
  options.signal?.addEventListener('abort', abortInput, { once: true })
  const abortOperation = () => ownedRemoteOperation?.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', abortOperation, { once: true })

  try {
    options.signal?.throwIfAborted()

    if (!(await input.canRead())) throw new Error('Audio source has an unsupported or unrecognizable format.')
    const track = await input.getPrimaryAudioTrack()

    if (!track) throw new Error('Audio source does not contain an audio track.')
    const firstTimestamp = await input.getFirstTimestamp([track])
    const startSec = options.startSec
    const endSec = options.endSec
    const sink = new AudioSampleSink(track)
    const trackSampleRate = await track.getSampleRate()

    // The source starts after the MP3 encoder delay, as decodeAudioData does.
    const leadingFrames = (await readInputGaplessWindow(
      input,
      [MP3],
      trackSampleRate,
      createRangeReader(source, options, ownedRemoteOperation),
      options.gaplessMemo,
    ))?.leadingFrames ?? 0

    const leadingSec = leadingFrames / trackSampleRate

    for await (const sample of sink.samples(
      startSec === undefined ? undefined : firstTimestamp + leadingSec + startSec,
      endSec === undefined ? undefined : firstTimestamp + leadingSec + endSec,
    )) {
      try {
        options.signal?.throwIfAborted()

        const sampleStartFrame = decodedSampleStartFrame(
          sample.timestamp,
          firstTimestamp,
          sample.sampleRate,
        ) - leadingFrames

        const rangeStartFrame = options.startFrame
          ?? (startSec === undefined ? 0 : Math.ceil(startSec * sample.sampleRate))

        const rangeEndFrame = options.endFrame
          ?? (endSec === undefined ? Number.MAX_SAFE_INTEGER : Math.ceil(endSec * sample.sampleRate))

        const firstFrame = Math.max(0, rangeStartFrame - sampleStartFrame)
        const lastFrame = Math.min(sample.numberOfFrames, rangeEndFrame - sampleStartFrame)

        for (let frameOffset = firstFrame; frameOffset < lastFrame; frameOffset += pageFrames) {
          options.signal?.throwIfAborted()
          const frameCount = Math.min(pageFrames, lastFrame - frameOffset)

          const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
            const plane = new Float32Array(frameCount)
            sample.copyTo(plane, {
              planeIndex,
              format: 'f32-planar',
              frameOffset,
              frameCount,
            })

            return plane
          })

          yield {
            startFrame: sampleStartFrame + frameOffset,
            frameCount,
            sampleRate: sample.sampleRate,
            channelCount: sample.numberOfChannels,
            planes,
          }
        }
      } finally {
        sample.close()
      }
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    throw error
  } finally {
    options.signal?.removeEventListener('abort', abortInput)
    options.signal?.removeEventListener('abort', abortOperation)
    disposeInput()

    if (!options.remoteOperation) ownedRemoteOperation?.dispose()
  }
}
