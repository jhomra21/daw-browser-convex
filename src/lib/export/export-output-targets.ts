import type { EncodeAudioBufferTarget } from '@daw-browser/audio-engine/export-mixdown'
import type { ExportAudioFormat } from '@daw-browser/shared'

export type ExportFileSink = {
  name: string
  target: Extract<EncodeAudioBufferTarget, { mode: 'stream' }>
  commit: () => Promise<{ byteLength?: number }>
  abort: (cause?: unknown) => Promise<void>
}

export type MixdownOutputTarget = {
  openFile: (fileName: string) => Promise<ExportFileSink | undefined>
  dispose?: () => Promise<void>
  saveBuffer: (input: {
    blob: Blob
    fileName: string
    types: FilePickerAcceptType[]
    format: ExportAudioFormat
    durationSec: number
    sampleRate: number
    signal: AbortSignal
  }) => Promise<{ destination: 'local'; name: string } | { destination: 'cloud'; name: string; url: string }>
}

export type StemOutputTarget = {
  openFile: (fileName: string) => Promise<ExportFileSink>
}

export type ExportOutputTargetFactory = {
  // False for a render that is project plumbing, such as a track freeze: it is not listed as a saved export.
  recordsExportHistory?: false
  resourceLimits?: {
    maximumFiles: number
    streaming: true
  }
  createMixdownTarget: (input: {
    projectId?: string
    localProject: boolean
    multiFormat: boolean
    firstFormat: ExportAudioFormat
    firstFileName: string
    firstFileTypes: FilePickerAcceptType[]
  }) => Promise<MixdownOutputTarget>
  createStemTarget: () => Promise<StemOutputTarget>
}
