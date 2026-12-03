import { normalizeTrackInstrumentParams, parseJsonValue } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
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

export const readMappedSaveProject = async (control: ProjectControlClient) => {
  const snapshot = await control.snapshotV2()
  const instrument = snapshot.processors.find((row) => row.processor.kind === 'instrument')
  const effect = snapshot.processors.find((row) => row.processor.kind === 'utility')

  return {
    revision: snapshot.project.revision,
    instrument: normalizeTrackInstrumentParams(parseJsonValue(instrument?.processor.params) ?? null),
    effect: effect?.processor.params,
  }
}
