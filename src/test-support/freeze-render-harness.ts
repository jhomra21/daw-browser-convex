import { createAudioBufferPcmSourceDescriptor, createDefaultReverbParams, createDefaultSynthParams } from '@daw-browser/shared'
import type { MidiNote } from '@daw-browser/shared'
import { createFreezeFileTarget, type FreezeSpool } from '~/lib/freeze/freeze-output-targets'
import { createExportQueue } from '~/lib/export/export-queue'
import { createTimelineExportService, type TimelineExportService } from '~/lib/export/timeline-export-service'
import type { ExportCloudRenderRowsSnapshot } from '~/lib/desired-playback-state'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { installPortableExportBrowserEnvironment } from '~/test-support/portable-export-browser-environment'
import { readFloat32Wav } from '~/test-support/freeze-parity'

export const TEST_BPM = 120

// A flat, short-release sine voice: the reverb after it is the only thing that rings on past the notes.
export const keysSynth = () => {
  const synth = createDefaultSynthParams()

  return {
    ...synth,
    ampEnvelope: { attackSec: 0.005, decaySec: 0.05, sustain: 1, releaseSec: 0.05 },
    filter: { ...synth.filter, enabled: false },
  }
}

// The reverb's modulation (chorus, spin) is a function of the time since the render began, so a render that starts at a clip is not the render that started at 0.
// Turned off, the reverb is time-invariant and a frozen file can null against the live signal.
export const keysReverb = () => ({ ...createDefaultReverbParams(), wet: 0.6, chorus: false, reflectionSpin: false, chorusAmountMs: 0, reflectionModAmountMs: 0 })

// One chord, held for two beats (one second at 120 bpm).
export const chord: MidiNote[] = [
  { id: 'c', beat: 0, length: 2, pitch: 60, velocity: 1 },
  { id: 'g', beat: 0, length: 2, pitch: 67, velocity: 1 },
]

// The portable environment's AudioBuffer holds no samples. The encoder and the sample-peak pass read them, so a freeze render needs a real one.
class SampleAudioBuffer {
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate: number
  readonly duration: number
  private readonly channels: Float32Array[]

  constructor(options: { numberOfChannels: number; length: number; sampleRate: number }) {
    this.numberOfChannels = options.numberOfChannels
    this.length = options.length
    this.sampleRate = options.sampleRate
    this.duration = options.length / options.sampleRate
    this.channels = Array.from({ length: options.numberOfChannels }, () => new Float32Array(options.length))
  }

  getChannelData(channel: number) {
    const data = this.channels[channel]

    if (!data) throw new RangeError('The channel does not exist.')

    return data
  }

  copyToChannel(source: Float32Array, channel: number, startInChannel = 0) {
    this.getChannelData(channel).set(source, startInChannel)
  }

  copyFromChannel(destination: Float32Array, channel: number, startInChannel = 0) {
    destination.set(this.getChannelData(channel).subarray(startInChannel, startInChannel + destination.length))
  }
}

export const installFreezeRenderEnvironment = async () => {
  const restore = await installPortableExportBrowserEnvironment()
  Object.defineProperty(globalThis, 'AudioBuffer', { configurable: true, value: SampleAudioBuffer })

  return restore
}

type HarnessInput = {
  projectId: string
  userId?: string
  getTracks: () => RuntimeTrack[]
  // The project tempo; TEST_BPM when absent.
  getBpm?: () => number
  getCloudRenderRows?: () => ExportCloudRenderRowsSnapshot | undefined
  // The frozen file of an asset key, as the playback resolver would read it.
  readAssetFile: (assetKey: string) => Promise<File | undefined>
  // A desktop session: the renderer and the plug-in attachments of the native export path.
  native?: Pick<Parameters<typeof createTimelineExportService>[0], 'nativeOfflinePcmRenderer' | 'getNativeOfflineExternalAttachments'>
}

/** The real export service and queue of a project, fed from test-owned state instead of the timeline component. */
export const createFreezeRenderHarness = (input: HarnessInput) => {
  const queue = createExportQueue()

  const service: TimelineExportService = createTimelineExportService({
    queue,
    ...input.native,
    nativeRendererRequired: input.native !== undefined,
    getTracks: input.getTracks,
    getProjectGeneration: () => 1,
    getBpm: () => input.getBpm?.() ?? TEST_BPM,
    getMasterVolume: () => 1,
    getProjectId: () => input.projectId,
    getUserId: () => input.userId,
    getCloudRenderRows: () => input.getCloudRenderRows?.(),
    getAutomationPatches: () => [],
    getEffectsExportSnapshot: () => undefined,
    getSidechainRoutes: () => [],
    loadCapturedClipBuffer: async () => ({ status: 'missing' }),
    resolveAudioSource: async (clip) => {
      const file = clip.sourceAssetKey ? await input.readAssetFile(clip.sourceAssetKey) : undefined

      if (!file) throw new Error(`Audio source for clip "${clip.id}" is unavailable.`)
      const wav = await readFloat32Wav(file)

      return createAudioBufferPcmSourceDescriptor({
        identity: clip.sourceAssetKey ?? clip.id,
        length: wav.frames,
        sampleRate: wav.sampleRate,
        numberOfChannels: wav.channelCount,
        copyFromChannel: (destination, channel, offset) => destination.set(wav.planes[channel]?.subarray(offset, offset + destination.length) ?? []),
      })
    },
  })

  // The whole project as the Export dialog renders it: one 32-bit float WAV, no tail trimming beyond the automatic tail.
  const exportProject = async (spool: FreezeSpool) => {
    const target = createFreezeFileTarget(spool)

    const outcome = await service.enqueueTimelineExport({
      range: { mode: 'whole' },
      formats: ['wav'],
      render: { sampleRate: 48_000, numberOfChannels: 2, normalization: { mode: 'none' }, tail: { mode: 'automatic', thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
      encoding: { bitrateByFormat: {}, wav: { codec: 'pcm-f32', dither: 'none' } },
    }, target.outputTargets)

    const spooled = target.take()

    if (outcome.type !== 'success' || !spooled) throw new Error(`Project export failed: ${outcome.type === 'error' ? outcome.message : outcome.type}`)
    const wav = await readFloat32Wav(spooled.file)
    await spooled.discard()

    return wav
  }

  return { queue, service, exportProject }
}
