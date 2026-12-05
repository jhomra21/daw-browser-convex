import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createDefaultGranularParams, externalAutomationParameterId, granularAutomationKey, instrumentAutomationKey, synthAutomationKey, type ProjectMidiMapping } from '@daw-browser/shared'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { listLocalExternalProcessors } from '~/lib/external-plugins'
import { addMappedSaveVst, mappedSaveProject as localProject, readMappedSaveProject as readSettled } from '~/test-support/mapped-save-project'
import { saveMappedMove } from './mapped-processor-save'

const mapped = (target: ProjectMidiMapping['target'], value: number) => ({ target, value })

test('a mapped effect parameter is saved with the processor\'s other parameters kept', async () => {
  const { project, control, trackId, effectInstanceId } = await localProject()
  const before = await readSettled(control)

  await saveMappedMove(control, project.id, mapped({ trackId, processorInstanceId: effectInstanceId, parameterId: 'utility.gainDb' }, -6))
  const after = await readSettled(control)

  expect(after.effect).toMatchObject({ version: 1, state: { gainDb: -6, width: 1, enabled: true } })
  expect(after.revision).toBeGreaterThan(before.revision)
})

test('a mapped instrument parameter is saved through the instrument\'s own parameter path', async () => {
  const { project, control, trackId, instrumentInstanceId } = await localProject()
  const parameterId = synthAutomationKey(trackId, instrumentInstanceId, 'filter.frequency')

  await saveMappedMove(control, project.id, mapped({ trackId, parameterId }, 800))
  const after = await readSettled(control)

  expect(after.instrument?.kind).toBe('synth')
  expect(after.instrument?.kind === 'synth' && after.instrument.params.filter.frequencyHz).toBe(800)
})

const savesInstrumentParameter = async (kind: 'sampler' | 'granular') => {
  const { project, control, trackId } = await localProject()
  const snapshot = await control.snapshotV2()

  await control.commitV1({
    version: 'v1',
    projectId: project.id,
    expectedRevision: snapshot.project.revision,
    idempotencyKey: crypto.randomUUID(),
    actions: [{ kind: 'instrument.set', target: { kind: 'track', track: { source: 'persisted', id: trackId } }, instrumentKind: kind, params: kind === 'granular' ? createDefaultGranularParams() : undefined }],
  })

  const instrument = (await readSettled(control)).instrument

  if (instrument?.kind !== kind) throw new Error(`The track plays no ${kind}.`)
  const parameterId = kind === 'sampler' ? instrumentAutomationKey(trackId, instrument.instanceId, 'amp.sustain') : granularAutomationKey(trackId, instrument.instanceId, 'position')

  await saveMappedMove(control, project.id, mapped({ trackId, parameterId }, 0.25))
  const after = (await readSettled(control)).instrument

  expect(after?.kind === 'sampler' ? after.params.ampEnvelope.sustain : after?.kind === 'granular' ? after.params.position : undefined).toBe(0.25)
}

test('a mapped Sampler parameter is saved through the instrument\'s own parameter path', () => savesInstrumentParameter('sampler'))

test('a mapped Granular parameter is saved through the instrument\'s own parameter path', () => savesInstrumentParameter('granular'))

test('a mapped VST parameter is saved as the plugin parameter override', async () => {
  const { control, trackId } = await localProject()
  const cloudProjectId = 'cloud-project-123'
  const instanceId = await addMappedSaveVst(cloudProjectId, trackId)
  const target = { trackId, processorInstanceId: instanceId, parameterId: externalAutomationParameterId(instanceId, 1) }

  await saveMappedMove(control, cloudProjectId, mapped(target, 0.8))

  expect((await listLocalExternalProcessors(cloudProjectId))[0]?.parameterOverrides).toMatchObject({ '1': 0.8 })
})

test('a revision conflict rebuilds the save from a fresh snapshot once', async () => {
  const { project, control, trackId, effectInstanceId } = await localProject()
  let competed = false

  const racing: ProjectControlClient = {
    ...control,
    commitV1: async (request) => {
      if (!competed) {
        competed = true
        await control.commitV1({ ...request, idempotencyKey: crypto.randomUUID(), actions: [{ kind: 'project.rename', name: 'Renamed meanwhile' }] })
      }

      return control.commitV1(request)
    },
  }

  await saveMappedMove(racing, project.id, mapped({ trackId, processorInstanceId: effectInstanceId, parameterId: 'utility.gainDb' }, -3))

  expect((await readSettled(control)).effect).toMatchObject({ state: { gainDb: -3 } })
})

test('a value the processor already holds commits nothing', async () => {
  const { project, control, trackId, effectInstanceId } = await localProject()
  const target = { trackId, processorInstanceId: effectInstanceId, parameterId: 'utility.gainDb' }
  await saveMappedMove(control, project.id, mapped(target, -6))
  const saved = await readSettled(control)

  await saveMappedMove(control, project.id, mapped(target, -6))

  expect((await readSettled(control)).revision).toBe(saved.revision)
})

test('a mapped track pan is saved as the track mix pan, leaving its volume', async () => {
  const { project, control, trackId } = await localProject()
  const trackOf = async () => (await control.snapshotV2()).tracks.find((track) => track.id === trackId)
  const volume = (await trackOf())?.volume

  await saveMappedMove(control, project.id, mapped({ trackId, parameterId: 'pan' }, -0.5))

  expect(await trackOf()).toMatchObject({ pan: -0.5, volume })
})
