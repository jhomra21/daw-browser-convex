import { automationTargetKey, createAudioEffectInstanceId, createAutomationTarget, type AutomationEnvelope } from '@daw-browser/shared'
import { sha256 } from '@noble/hashes/sha2.js'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'
import { chord, createFreezeRenderHarness, keysReverb, keysSynth, TEST_BPM } from '~/test-support/freeze-render-harness'
import type { WavPcm } from '~/test-support/freeze-parity'
import { createFreezeController } from './freeze-controller'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { projectTrackFreezes } from './project-track-freezes'

type BounceHooks = { onRender?: () => void | Promise<void> }

export const hashOf = (wav: WavPcm) => Array.from(sha256(new Uint8Array(wav.planes.flatMap((plane) => Array.from(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))))), (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * A local project whose Keys track (synth, reverb, volume and reverb automation, a send into Aux, output into the group Bus, two chords)
 * is ready to bounce, with the real export service behind a controller. `hooks.onRender` runs when a render is about to start.
 */
export const createLocalBounceWorld = async (options: { sidechainTarget?: boolean } = {}) => {
  const project = await createLocalProject(`Bounce ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const aux = await repository.createTrack({ kind: 'audio', name: 'Aux', channelRole: 'return' })
  const bus = await repository.createTrack({ kind: 'audio', name: 'Bus', channelRole: 'group' })
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys', color: '#ff8800', sends: [{ targetId: aux.id, amount: 0.5 }] })
  const midi = { wave: 'sine' as const, notes: chord }
  const first = await repository.createClip({ trackId: keys.id, startSec: 1, duration: 1, name: 'A', midi })
  const second = await repository.createClip({ trackId: keys.id, startSec: 30, duration: 1, name: 'B', midi })
  const reverbId = createAudioEffectInstanceId()

  await setLocalEffect(projectId, keys.id, 'instrument', { kind: 'synth', instanceId: `synth:${keys.id}`, params: keysSynth() })
  await setLocalEffectInstance(projectId, keys.id, 'reverb', keysReverb(), { instanceId: reverbId })
  await repository.updateTrack({ trackId: keys.id, volume: 0.4, muted: false, groupId: bus.id })

  const reverbTarget = createAutomationTarget({ kind: 'track', trackId: keys.id }, reverbId)
  const volumeTarget = { kind: 'track' as const, trackId: keys.id }

  const envelopes: AutomationEnvelope[] = [
    { id: 'reverb-wet', projectId, target: reverbTarget, targetKey: automationTargetKey(reverbTarget, 'reverb.wet'), parameterId: 'reverb.wet', enabled: true, updatedAt: 1, points: [{ id: 'a', timeSec: 0, value: 0.3, interpolation: 'hold' }] },
    { id: 'volume-ramp', projectId, target: volumeTarget, targetKey: automationTargetKey(volumeTarget, 'volume'), parameterId: 'volume', enabled: true, updatedAt: 1, points: [{ id: 'a', timeSec: 0, value: 1, interpolation: 'linear' }, { id: 'b', timeSec: 8, value: 0.2, interpolation: 'linear' }] },
  ]

  for (const envelope of envelopes) await setLocalAutomationEnvelope(projectId, envelope)

  let tracks: RuntimeTrack[] = []
  let bpm = TEST_BPM

  const refresh = async () => {
    const snapshot = await repository.loadSnapshot()

    tracks = projectTrackFreezes(snapshot.tracks.map((row): RuntimeTrack => ({
      ...row,
      clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
    })), snapshot.freezes ?? [])

    return tracks
  }

  await refresh()

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    getBpm: () => bpm,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  const history: HistoryEntry[] = []
  const spool = createOpfsFreezeSpool()
  // Track ids a test marks as carrying a VST3 processor.
  const externalTargets = new Set<string>()
  const hooks: BounceHooks = {}
  let renders = 0

  // Counts and observes every freeze render the controller starts; project exports go through `harness.exportProject`, which does not pass here.
  const exportService: typeof harness.service = {
    ...harness.service,
    submitPreparedTimelineExport: (prepared, targets) => {
      renders += 1
      void hooks.onRender?.()

      return harness.service.submitPreparedTimelineExport(prepared, targets)
    },
  }

  const controller = createFreezeController({
    projectId,
    project: { kind: 'local' },
    runtime: 'browser',
    exportService,
    readTrack: async (trackId) => (await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => options.sidechainTarget ? [{ sourceTrackId: aux.id, targetTrackId: keys.id, effectInstanceId: 'gate' }] : [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => externalTargets,
    refreshTimeline: async () => {},
    spool,
    pushHistory: (entry) => history.push(entry),
  })

  const exportAt = async (atBpm: number) => {
    bpm = atBpm
    await refresh()

    return harness.exportProject(spool)
  }

  return { projectId, repository, aux, bus, keys, first, second, envelopes, externalTargets, refresh, history, exportAt, controller, hooks, renders: () => renders }
}
