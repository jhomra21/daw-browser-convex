import 'fake-indexeddb/auto'
import { createRoot, createSignal, flush } from 'solid-js'
import { expect, test } from 'bun:test'
import type { ProjectMidiMapping } from '@daw-browser/shared'
import { LOCAL_MIDI_MAPPINGS_KEY } from '~/lib/local-control/local-control-midi-mappings'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { useProjectMidiMappings } from './useProjectMidiMappings'

const mapping: ProjectMidiMapping = {
  id: 'm1', source: { kind: 'cc', controller: 7 }, target: { trackId: 'track:a', parameterId: 'volume' }, outputMin: 0, outputMax: 1,
}

const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Bun.sleep(1); flush() } }

test('an unrelated local write keeps the same mapping list', async () => {
  const projectId = `project:mappings-${crypto.randomUUID()}`
  await saveLocalProjectState(projectId, LOCAL_MIDI_MAPPINGS_KEY, [mapping])
  const mappings = createRoot(() => useProjectMidiMappings(() => projectId, () => undefined))
  flush()
  await settle()
  const first = mappings()
  expect(first).toEqual([mapping])

  notifyLocalProjectChanged(projectId)
  await settle()
  expect(mappings()).toBe(first)

  await saveLocalProjectState(projectId, LOCAL_MIDI_MAPPINGS_KEY, [{ ...mapping, outputMax: 0.5 }])
  notifyLocalProjectChanged(projectId)
  await settle()
  expect(mappings()).toEqual([{ ...mapping, outputMax: 0.5 }])
})

test('an equal cloud list delivered again keeps the same mapping list', () => {
  const [cloud, setCloud] = createSignal<readonly ProjectMidiMapping[] | undefined>([mapping])
  const mappings = createRoot(() => useProjectMidiMappings(() => 'cloud-project', cloud))
  flush()
  const first = mappings()
  setCloud([{ ...mapping }])
  flush()
  expect(mappings()).toBe(first)
})
