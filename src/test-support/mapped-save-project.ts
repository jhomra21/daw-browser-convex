import { normalizeTrackInstrumentParams, parseJsonValue } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { setLocalExternalProcessor } from '~/lib/external-plugins'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient, type ProjectControlClient } from '~/lib/project-control-client'

const trackRef = { source: 'client', clientRef: 'keys' } as const

// A local project with one instrument track that plays a Synth and holds a Utility effect, reached through project control.
export const mappedSaveProject = async () => {
  const project = await createLocalProject(`Mapped save ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  const snapshot = await control.snapshotV2()

  await control.commitV1({
    version: 'v1',
    projectId: project.id,
    expectedRevision: snapshot.project.revision,
    idempotencyKey: crypto.randomUUID(),
    actions: [
      { kind: 'track.create', clientRef: 'keys', trackKind: 'instrument' },
      { kind: 'instrument.set', target: { kind: 'track', track: trackRef }, instrumentKind: 'synth' },
      { kind: 'effect.upsert', target: { kind: 'track', track: trackRef }, clientRef: 'gain', effectKind: 'utility' },
    ],
  })

  const created = await control.snapshotV2()
  const instrument = created.processors.find((row) => row.processor.kind === 'instrument')
  const effect = created.processors.find((row) => row.processor.kind === 'utility')
  const track = instrument && 'trackId' in instrument.target ? instrument.target : undefined
  const instrumentParams = normalizeTrackInstrumentParams(parseJsonValue(instrument?.processor.params) ?? null)

  if (!track || !effect?.instanceId || !instrumentParams) throw new Error('The project was not set up.')

  return { project, control, trackId: track.trackId, instrumentInstanceId: instrumentParams.instanceId, effectInstanceId: effect.instanceId }
}

// A VST3 effect with one writable parameter (id 1, held at 0.25) on the track; resolves with its instance ID.
export const addMappedSaveVst = async (projectId: string, trackId: string) => {
  const instanceId = crypto.randomUUID()

  await setLocalExternalProcessor(projectId, {
    instanceId,
    targetId: trackId,
    index: 0,
    manifest: {
      identity: { format: 'vst3', classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64', binaryFingerprint: 'a'.repeat(64) },
      role: 'effect',
      audioInputs: [{ name: 'Input', channels: 2, enabled: true }],
      audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
      sidechainInputs: [],
      parameters: [{ id: 1, title: 'Gain', unit: '', minimum: 0, maximum: 1, defaultValue: 0.5, stepCount: 100, readOnly: false, hidden: false }],
      latencyFrames: 0,
      tailFrames: 0,
      supportsBypass: true,
      supportsEditor: false,
      supportsState: true,
    },
    parameterOverrides: { '1': 0.25 },
    latencyFrames: 0,
    tailFrames: 0,
    bypassed: false,
    health: { state: 'ready', updatedAt: 1 },
    updatedAt: 1,
  })

  return instanceId
}

export const readMappedSaveProject = async (control: ProjectControlClient) => {
  const snapshot = await control.snapshotV2()
  const instrument = snapshot.processors.find((row) => row.processor.kind === 'instrument')
  const effect = snapshot.processors.find((row) => row.processor.kind === 'utility')
  const external = snapshot.processors.find((row) => row.processor.kind === 'external-vst3')

  return {
    external: external?.processor.params,
    revision: snapshot.project.revision,
    instrument: normalizeTrackInstrumentParams(parseJsonValue(instrument?.processor.params) ?? null),
    effect: effect?.processor.params,
  }
}
