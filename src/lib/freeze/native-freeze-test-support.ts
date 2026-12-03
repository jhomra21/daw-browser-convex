import { createHash } from 'node:crypto'
import { externalProcessorSchema, type ExternalProcessor } from '@daw-browser/external-plugins'
import type { NativeOfflinePcmChunk, NativeOfflineRenderPlan } from '@daw-browser/audio-engine/native-host-wire'
import type { NativeVstAutomationSegment } from '@daw-browser/audio-engine/native-host-wire'
import { nativeExternalLatencyFrames } from '~/lib/export/native-offline-render-plan'
import { createDesktopNativeOfflinePcmRenderer } from '~/lib/export/desktop-native-offline-pcm-renderer'

export const KEYS_BODY_SEC = 1
export const BUNDLE_FINGERPRINT = 'b'.repeat(64)
export const BINARY_FINGERPRINT = 'a'.repeat(64)
export const PLUGIN_LATENCY_FRAMES = 256

/** A VST3 instrument as the catalog persists it for a track. */
export const vst3Instrument = (input: { instanceId: string; targetId: string; bundleFingerprint?: string; supportsState?: boolean }): ExternalProcessor => externalProcessorSchema.parse({
  instanceId: input.instanceId,
  targetId: input.targetId,
  index: 0,
  manifest: {
    identity: { format: 'vst3', classId: 'class-keys', vendor: 'Vendor', name: 'Keys', version: '1', architecture: 'arm64', binaryFingerprint: BINARY_FINGERPRINT },
    role: 'instrument',
    audioInputs: [],
    audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [],
    parameters: [{ id: 1, title: 'Cutoff', unit: '', minimum: 0, maximum: 1, defaultValue: 0.5, stepCount: 0, readOnly: false, hidden: false }],
    latencyFrames: PLUGIN_LATENCY_FRAMES,
    tailFrames: null,
    supportsBypass: true,
    supportsEditor: false,
    supportsState: input.supportsState ?? false,
  },
  parameterOverrides: {},
  latencyFrames: PLUGIN_LATENCY_FRAMES,
  tailFrames: null,
  bypassed: false,
  health: { state: 'ready', updatedAt: 1 },
  updatedAt: 1,
  launchReference: { version: 1, classId: 'class-keys', vendorId: 'Vendor', architecture: 'arm64', bundleFingerprint: input.bundleFingerprint ?? BUNDLE_FINGERPRINT, binaryFingerprint: BINARY_FINGERPRINT, scannerCatalogVersion: 2 },
})

export const stateBytes = (text: string) => {
  const bytes = new TextEncoder().encode(text)

  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

export type NativeHostScenario =
  // The host refuses before it renders a frame: the plug-in is untrusted, changed or fails preflight.
  | { kind: 'refuse'; error: string }
  // The plug-in worker dies after this many frames.
  | { kind: 'crash'; afterFrames: number }
  // The render stops after its first chunk and waits for a cancel.
  | { kind: 'hang' }
  | { kind: 'render'; tail: 'decay' | 'ring' }

const CHUNK_FRAMES = 8_192

/** What the plug-in plays, in frames since the start of the group: a tone for the clip body, then a decaying or a ringing tail. */
export const idealPluginSignal = (frame: number, sampleRate: number, tail: 'decay' | 'ring') => {
  const sec = frame / sampleRate
  const tone = Math.sin(2 * Math.PI * 440 * sec)

  if (sec < KEYS_BODY_SEC) return 0.5 * tone
  if (tail === 'ring') return 0.25 * tone

  return 0.5 * Math.exp(-(sec - KEYS_BODY_SEC) / 0.3) * tone
}

/** The native offline renderer's host side: it records every job and plays the ideal signal late by the plug-in latency the plan declares. */
export const createFakeNativeHost = () => {
  const plans: { jobId: string; plan: NativeOfflineRenderPlan; framesRendered: number }[] = []
  const canceled: string[] = []
  const releases = new Map<string, () => void>()
  let scenario: NativeHostScenario = { kind: 'render', tail: 'decay' }
  let afterJob: (() => Promise<void>) | undefined
  let chunkSeen: () => void = () => {}
  const firstChunk = new Promise<void>((resolve) => { chunkSeen = resolve })
  let concurrent = 0
  let maxConcurrent = 0

  const bridge = {
    start: async (jobId: string, plan: NativeOfflineRenderPlan, onChunk: (chunk: NativeOfflinePcmChunk) => void | Promise<void>) => {
      const job = { jobId, plan, framesRendered: 0 }
      plans.push(job)
      concurrent += 1
      maxConcurrent = Math.max(maxConcurrent, concurrent)

      try {
        if (scenario.kind === 'refuse') return { ok: false as const, error: scenario.error }
        const latency = nativeExternalLatencyFrames(plan.externalAttachments)
        const tail = scenario.kind === 'render' ? scenario.tail : 'decay'

        for (let start = 0; start < plan.totalFrames; start += CHUNK_FRAMES) {
          const frameCount = Math.min(CHUNK_FRAMES, plan.totalFrames - start)

          if (scenario.kind === 'crash' && start >= scenario.afterFrames) return { ok: false as const, error: 'The VST3 worker stopped responding.' }

          const plane = Float32Array.from({ length: frameCount }, (_, index) => {
            const frame = start + index - latency

            return frame < 0 ? 0 : idealPluginSignal(frame, plan.sampleRateHz, tail)
          })

          await onChunk({ startFrame: start, frameCount, channelCount: plan.channelCount, planes: Array.from({ length: plan.channelCount }, () => plane) })
          job.framesRendered = start + frameCount
          chunkSeen()

          if (scenario.kind === 'hang') {
            await new Promise<void>((resolve) => releases.set(jobId, resolve))

            return { ok: false as const, error: 'The native offline render was canceled.' }
          }
        }

        await afterJob?.()

        return { ok: true as const }
      } finally {
        concurrent -= 1
      }
    },
    cancel: async (jobId: string) => {
      canceled.push(jobId)
      releases.get(jobId)?.()

      return { accepted: true }
    },
  }

  return {
    plans,
    canceled,
    maxConcurrent: () => maxConcurrent,
    play: (next: NativeHostScenario) => { scenario = next },
    /** Runs when a job has rendered its last frame, before the host answers. */
    afterEachJob: (run: () => Promise<void>) => { afterJob = run },
    /** Settles once any job has delivered a chunk. */
    firstChunk,
    renderer: createDesktopNativeOfflinePcmRenderer(bridge),
  }
}

/** The VST parameter segments a schedule window carries, decoded from its wire form. */
export const vstAutomationSegmentsOf = (plan: NativeOfflineRenderPlan): NativeVstAutomationSegment[] => plan.scheduleWindows.flatMap((payload) => {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const instrumentCount = view.getUint32(44, true)
  const sourceCount = view.getUint32(48, true)
  const automationCount = view.getUint32(52, true)
  const decoder = new TextDecoder()
  let offset = 72 + instrumentCount * 48 + sourceCount * 112

  return Array.from({ length: automationCount }, (): NativeVstAutomationSegment => {
    const instanceLength = view.getUint32(offset, true)
    const instanceId = decoder.decode(payload.subarray(offset + 4, offset + 4 + instanceLength))
    offset += 4 + instanceLength
    const parameterId = view.getUint32(offset, true)
    const startFrame = Number(view.getBigUint64(offset + 4, true))
    const endFrame = Number(view.getBigUint64(offset + 12, true))
    const startValue = view.getFloat64(offset + 20, true)
    const endValue = view.getFloat64(offset + 28, true)
    const interpolation = view.getUint32(offset + 36, true) === 1 ? 'linear' : 'hold'
    offset += 40

    return { instanceId, parameterId, startFrame, endFrame, startValue, endValue, interpolation }
  })
})
