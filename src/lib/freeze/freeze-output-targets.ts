import type { StreamTargetChunk } from 'mediabunny'
import type { ExportFileSink, ExportOutputTargetFactory } from '~/lib/export/export-output-targets'
import { createLocalAsset, deleteLocalAsset } from '~/lib/local-assets'
import type { uploadFreezeSegments, UploadedFreezeSegment } from './freeze-cloud-upload'

export type SpooledFreezeFile = {
  file: File
  discard: () => Promise<void>
}

type OpenFreezeSpoolFile = {
  writable: WritableStream<StreamTargetChunk>
  finish: () => Promise<SpooledFreezeFile>
  abort: () => Promise<void>
}

export type FreezeSpool = {
  create: () => Promise<OpenFreezeSpoolFile>
}

const SPOOL_DIRECTORY = 'freeze-spools'

/** Spools a render into a file of the origin private file system, so a long f32 render is never held in memory. */
export const createOpfsFreezeSpool = (): FreezeSpool => ({
  create: async () => {
    const root = await navigator.storage.getDirectory()
    const directory = await root.getDirectoryHandle(SPOOL_DIRECTORY, { create: true })
    const name = `${crypto.randomUUID()}.wav`
    const handle = await directory.getFileHandle(name, { create: true })
    const writable = await handle.createWritable?.()

    if (!writable) throw new Error('This browser cannot write the freeze render to disk.')
    const remove = () => directory.removeEntry(name).catch(() => undefined)

    return {
      writable,
      // The file system may leave a spooled file untyped; the type tells the asset store and the upload what it holds.
      finish: async () => ({ file: new File([await handle.getFile()], name, { type: 'audio/wav' }), discard: remove }),
      abort: async () => {
        await writable.abort().catch(() => undefined)
        await remove()
      },
    }
  },
})

/**
 * An export target for one freeze render group: the mixdown WAV streams into a spool file, and `take` hands the finished
 * file over. `failure` is the error that aborted the sink, which tells a full disk from any other render error.
 */
export const createFreezeFileTarget = (spool: FreezeSpool) => {
  let spooled: SpooledFreezeFile | undefined
  let failure: Error | undefined

  const openFile = async (fileName: string): Promise<ExportFileSink> => {
    const open = await spool.create()
    let settled = false

    const commit = async () => {
      if (settled) return {}

      try {
        await open.writable.close()
      } catch (error) {
        failure = error instanceof Error ? error : undefined
        throw error
      }

      settled = true
      spooled = await open.finish()

      return { byteLength: spooled.file.size }
    }

    const abort = async (cause?: unknown) => {
      if (settled) return
      settled = true
      failure = cause instanceof Error ? cause : undefined
      await open.abort()
    }

    return { name: fileName, target: { mode: 'stream', writable: open.writable, close: async () => { await commit() }, abort }, commit, abort }
  }

  const outputTargets: ExportOutputTargetFactory = {
    resourceLimits: { maximumFiles: 1, streaming: true },
    // A freeze is not a user export: it is not listed in the project's export history.
    recordsExportHistory: false,
    createMixdownTarget: async () => ({
      openFile,
      saveBuffer: async () => { throw new Error('A freeze render streams into its spool file.') },
    }),
    createStemTarget: async () => { throw new Error('A freeze renders one mixdown, not stems.') },
  }

  return {
    outputTargets,
    failure: () => failure,
    take: () => {
      const file = spooled
      spooled = undefined

      return file
    },
  }
}

export type FreezeUploadFetch = Parameters<typeof uploadFreezeSegments>[0]['fetch']

export type FreezeUpload = NonNullable<Parameters<typeof uploadFreezeSegments>[0]['upload']>

export type FreezeWavFacts = { sampleRate: number; channelCount: 1 | 2; durationSec: number }

const HEADER_BYTES = 4096

/** Reads the format and the length of a spooled WAV from its header chunks, not from its samples. */
export const readFreezeWavFacts = async (file: Blob): Promise<FreezeWavFacts> => {
  const view = new DataView(await file.slice(0, HEADER_BYTES).arrayBuffer())
  let sampleRate = 0
  let channelCount = 0
  let bytesPerFrame = 0
  let offset = 12

  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8

    if (id === 'fmt ') {
      channelCount = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bytesPerFrame = view.getUint16(body + 12, true)
    }

    if (id === 'data') {
      const available = file.size - body
      const dataBytes = size === 0 || size > available ? available : size

      if (sampleRate <= 0 || bytesPerFrame <= 0 || (channelCount !== 1 && channelCount !== 2)) break

      return { sampleRate, channelCount, durationSec: Math.floor(dataBytes / bytesPerFrame) / sampleRate }
    }

    offset = body + size + (size % 2)
  }

  throw new Error('The freeze render is not a readable WAV file.')
}

export type RenderedFreezeFile = { segmentId: string; file: File; facts: FreezeWavFacts }

/** Writes each segment file into the local project as a hidden 'freeze' asset. A failure removes the assets already written. */
export const storeLocalFreezeSegments = async (input: {
  projectId: string
  files: readonly RenderedFreezeFile[]
  signal: AbortSignal
}): Promise<UploadedFreezeSegment[]> => {
  const stored: UploadedFreezeSegment[] = []

  try {
    for (const { segmentId, file, facts } of input.files) {
      const row = await createLocalAsset({
        projectId: input.projectId,
        file,
        signal: input.signal,
        metadata: { sourceKind: 'freeze', durationSec: facts.durationSec, sampleRate: facts.sampleRate, channelCount: facts.channelCount },
      })

      stored.push({ segmentId, assetKey: row.id })
    }
  } catch (error) {
    await discardLocalFreezeAssets(input.projectId, stored.map((segment) => segment.assetKey))
    throw error
  }

  return stored
}

export const discardLocalFreezeAssets = async (projectId: string, assetKeys: readonly string[]) => {
  for (const assetKey of assetKeys) await deleteLocalAsset(projectId, assetKey)
}
