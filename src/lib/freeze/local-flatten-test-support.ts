import { externalProcessorSchema } from '@daw-browser/external-plugins'
import { automationTargetKey, createAudioEffectInstanceId, createAutomationTarget, createDefaultArpeggiatorParams, type AutomationEnvelope } from '@daw-browser/shared'
import { sha256 } from '@noble/hashes/sha2.js'
import { persistLocalExternalProcessorState, setLocalExternalProcessor } from '~/lib/external-plugins'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { keysReverb, keysSynth, chord } from '~/test-support/freeze-render-harness'
import { readLocalFrozenTrackFingerprints } from './local-track-freeze-fingerprints'
import { createFloat32WavFile } from './freeze-wav-fixture'
import { projectTrackFreezes } from './project-track-freezes'
import { setLocalTrackFreeze } from './local-track-freeze-store'
import { makeFreeze } from './freeze-test-fixtures'

export const FLATTEN_BPM = 120

const vst3Processor = (instanceId: string, targetId: string) => externalProcessorSchema.parse({
  instanceId,
  targetId,
  index: 1,
  manifest: {
    identity: { format: 'vst3', classId: 'class-1', vendor: 'Vendor', name: 'Fixture', version: '1', architecture: 'arm64', discoveredPath: '/local/Fixture.vst3', binaryFingerprint: 'a'.repeat(64) },
    role: 'effect',
    audioInputs: [{ name: 'Input', channels: 2, enabled: true }],
    audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [],
    parameters: [{ id: 1, title: 'Gain', unit: '', minimum: 0, maximum: 1, defaultValue: 0.5, stepCount: 100, readOnly: false, hidden: false }],
    latencyFrames: 0,
    tailFrames: 0,
    supportsBypass: true,
    supportsEditor: true,
    supportsState: true,
  },
  parameterOverrides: { '1': 0.25 },
  latencyFrames: 0,
  tailFrames: 0,
  bypassed: false,
  health: { state: 'ready', updatedAt: 1 },
  updatedAt: 1,
})

export const readFlattenTrack = async (projectId: string, trackId: string): Promise<RuntimeTrack | undefined> => {
  const snapshot = await createLocalTimelineRepository(projectId).loadSnapshot()

  const tracks = snapshot.tracks.map((row): RuntimeTrack => ({
    ...row,
    clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
  }))

  return projectTrackFreezes(tracks, snapshot.freezes ?? []).find((track) => track.id === trackId)
}

// Keys (instrument track) holds everything a Flatten removes or keeps, then is frozen over two MIDI clips with a real freeze file.
// Needs the fake OPFS installed: the freeze asset has a file, so it is readable.
export const seedFlattenableProject = async () => {
  const project = await createLocalProject(`Flatten ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const drums = await repository.createTrack({ kind: 'audio', name: 'Drums' })
  const aux = await repository.createTrack({ kind: 'audio', name: 'Aux', channelRole: 'return' })
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys', color: '#ff8800' })
  const midi = { wave: 'sine' as const, notes: chord }
  const clipA = await repository.createClip({ trackId: keys.id, startSec: 2, duration: 4, name: 'A', midi })
  const clipB = await repository.createClip({ trackId: keys.id, startSec: 10, duration: 4, name: 'B', midi })
  const drumsClip = await repository.createClip({ trackId: drums.id, startSec: 0, duration: 2, name: 'Loop', midi })

  const synthId = `synth:${keys.id}`
  const reverbId = createAudioEffectInstanceId()
  const keysCompressorId = createAudioEffectInstanceId()
  const drumsCompressorId = createAudioEffectInstanceId()

  await setLocalEffect(projectId, keys.id, 'instrument', { kind: 'synth', instanceId: synthId, params: keysSynth() })
  await setLocalEffect(projectId, keys.id, 'arp', createDefaultArpeggiatorParams())
  await setLocalEffectInstance(projectId, keys.id, 'reverb', keysReverb(), { instanceId: reverbId })
  await setLocalEffectInstance(projectId, keys.id, 'compressor', {}, { instanceId: keysCompressorId })
  await setLocalEffectInstance(projectId, drums.id, 'compressor', {}, { instanceId: drumsCompressorId })
  await repository.setSidechainRoute({ sourceTrackId: drums.id, targetTrackId: keys.id, effectInstanceId: keysCompressorId })
  await repository.setSidechainRoute({ sourceTrackId: keys.id, targetTrackId: drums.id, effectInstanceId: drumsCompressorId })

  const reverbTarget = createAutomationTarget({ kind: 'track', trackId: keys.id }, reverbId)
  const volumeTarget = { kind: 'track' as const, trackId: keys.id }

  const deviceEnvelope: AutomationEnvelope = {
    id: 'reverb-wet', projectId, target: reverbTarget, targetKey: automationTargetKey(reverbTarget, 'reverb.wet'), parameterId: 'reverb.wet', enabled: true, updatedAt: 1,
    points: [{ id: 'a', timeSec: 0, value: 0.3, interpolation: 'hold' }],
  }

  const volumeEnvelope: AutomationEnvelope = {
    id: 'volume-ramp', projectId, target: volumeTarget, targetKey: automationTargetKey(volumeTarget, 'volume'), parameterId: 'volume', enabled: true, updatedAt: 1,
    points: [{ id: 'a', timeSec: 0, value: 1, interpolation: 'linear' }, { id: 'b', timeSec: 8, value: 0.2, interpolation: 'linear' }],
  }

  await setLocalAutomationEnvelope(projectId, deviceEnvelope)
  await setLocalAutomationEnvelope(projectId, volumeEnvelope)

  const processor = await setLocalExternalProcessor(projectId, vst3Processor(crypto.randomUUID(), keys.id))
  const stateBytes = new Uint8Array([3, 1, 4, 1, 5])
  const stateHash = Array.from(sha256(stateBytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
  await persistLocalExternalProcessorState(projectId, processor.instanceId, { bytes: stateBytes, sha256: stateHash })

  await repository.updateTrack({ trackId: keys.id, volume: 0.4, muted: true, soloed: true, sends: [{ targetId: aux.id, amount: 0.5 }] })

  const asset = await createLocalAsset({
    projectId,
    file: await createFloat32WavFile({ name: 'keys-freeze.wav', frames: 48_000 * 20 }),
    metadata: { sourceKind: 'freeze', durationSec: 20, sampleRate: 48_000, channelCount: 2 },
  })

  const unfrozenKeys = await readFlattenTrack(projectId, keys.id)

  if (!unfrozenKeys) throw new Error('Keys is missing.')
  const fingerprints = await readLocalFrozenTrackFingerprints(projectId, unfrozenKeys)

  const freeze = makeFreeze({
    trackId: keys.id,
    renderedBpm: FLATTEN_BPM,
    segments: [{ id: 'seg-1', assetKey: asset.id, startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [
      { id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 },
      { id: 'w2', segmentId: 'seg-1', contentOriginFileSec: 10, bodyEndFileSec: 14, tailEndFileSec: 16 },
    ],
    clipWindowIds: { [clipA.historyRef]: 'w1', [clipB.historyRef]: 'w2' },
    lockedInputsFingerprint: fingerprints.lockedInputsFingerprint,
    clipsFingerprintAtFreeze: fingerprints.clipsFingerprint,
  })

  await setLocalTrackFreeze(projectId, freeze)

  return { projectId, repository, keys, drums, aux, clipA, clipB, drumsClip, asset, freeze, processor, deviceEnvelope, volumeEnvelope, keysCompressorId, drumsCompressorId }
}

// Every stored row of the project, in a stable order, so two states compare with toEqual.
export const snapshotProjectRows = async (projectId: string) => {
  const db = await openLocalProjectDb(projectId)
  const byId = <Row extends { id: string }>(rows: Row[]) => rows.sort((left, right) => left.id.localeCompare(right.id))

  return {
    entities: (await db.getAll('entities')).sort((left, right) => `${left.kind}/${left.id}`.localeCompare(`${right.kind}/${right.id}`)),
    assets: byId(await db.getAll('assets')),
    artifacts: byId(await db.getAll('externalPluginArtifacts')),
  }
}
