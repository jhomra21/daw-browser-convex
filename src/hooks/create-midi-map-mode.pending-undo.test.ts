import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createRoot } from 'solid-js'
import type { ControlActionV1 } from '@daw-browser/control'
import { setupPendingEditHistory } from '~/test-support/pending-edit-history'
import { commitProjectAction } from '~/lib/project-control-commit'
import { learnedMappingEdit, mappingDraft } from '~/lib/midi/midi-mapping-edit'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import { createMidiMapMode } from './create-midi-map-mode'

let restoreWindow = () => {}

beforeAll(() => { restoreWindow = installHermeticWindow({}) })

afterAll(() => restoreWindow())

test('Undo pressed while a MIDI mapping edit is saving waits for it, then restores the old mapping', async () => {
  const { project, track, control, real, history, release } = await setupPendingEditHistory()
  const mapping = learnedMappingEdit('mapping', { kind: 'cc', controller: 7, channel: 1 }, { targetKey: track.id, parameterId: 'volume' })

  if (!mapping) throw new Error('Expected a supported mapping.')

  await commitProjectAction(real, project.id, (snapshot): ControlActionV1 => ({
    kind: 'midi.mapping.add',
    mapping: mappingDraft(mapping, snapshot),
  }))

  const map = createRoot(() => createMidiMapMode({
    projectId: () => project.id,
    userId: () => 'local',
    midi: { subscribe: () => () => undefined },
    pushHistory: history.pushHistory,
    trackEdit: history.trackEdit,
    control: () => control,
    replays: () => 0,
  }))

  const shown = (await real.snapshotV2()).midiMappings[0]

  if (!shown) throw new Error('Expected a mapping.')

  const before = { min: shown.outputMin, max: shown.outputMax }
  const saving = map.setRange(shown, { outputMin: 0.25 })
  const undo = history.handleUndo()
  release()

  await saving
  await undo

  const stored = (await real.snapshotV2()).midiMappings[0]

  expect({ min: stored?.outputMin, max: stored?.outputMax }).toEqual(before)
})
