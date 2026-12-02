import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createRoot, createSignal, flush } from 'solid-js'
import { automationTargetKey, synthAutomationKey, type SynthParams } from '@daw-browser/shared'
import { createMappedMoveFollower } from '~/lib/midi/mapped-move-follower'
import type { MappedMove } from '~/lib/midi/project-midi-mapping-router'
import { mappedSaveProject, readMappedSaveProject } from '~/test-support/mapped-save-project'
import { createPersistedEffectState } from './create-persisted-effect-state'
import { overlaySynthAutomationValues } from './synth-automation'
import { saveMappedMove } from './mapped-processor-save'

test('an open Synth shows the controller while it moves and holds the saved value after it settles, without writing it again', async () => {
  const { project, control, trackId, instrumentInstanceId } = await mappedSaveProject()
  const parameterId = synthAutomationKey(trackId, instrumentInstanceId, 'filter.frequency')
  const targetKey = automationTargetKey({ kind: 'track', trackId }, parameterId)
  const initial = await readMappedSaveProject(control)

  if (initial.instrument?.kind !== 'synth') throw new Error('The track plays no Synth.')
  const [row, setRow] = createSignal<SynthParams | undefined>(initial.instrument.params)
  let held: ReadonlyMap<string, number> = new Map()
  const writes: string[] = []

  const state = createRoot(() => createPersistedEffectState<SynthParams | undefined, SynthParams>({
    targetId: () => trackId,
    row,
    readQueryParams: (params) => params,
    createInitialParams: () => undefined,
    serializeParams: JSON.stringify,
    applyToEngine: () => 'applied',
    persistParams: () => {
      writes.push('persist')

      return { kind: 'committed-unordered' }
    },
    history: () => { writes.push('history') },
  }))

  const display = () => {
    const params = state.params()

    return params && overlaySynthAutomationValues(params, new Map([['filter.frequency', parameterId]]), held).filter.frequencyHz
  }

  flush()
  await state.flushPending()
  expect(display()).toBe(12000)

  let fire = () => {}
  let saved: Promise<void> = Promise.resolve()

  const follower = createMappedMoveFollower({
    settleMs: 250,
    scheduler: {
      schedule: (callback) => {
        fire = callback

        return 1
      },
      clear: () => {},
    },
    show: (values) => { held = values },
    save: (move) => {
      saved = saveMappedMove(control, project.id, move)

      return saved
    },
    failed: (cause) => { throw cause },
  })

  const move: MappedMove = {
    targetKey,
    target: { trackId, parameterId },
    parameter: { instanceId: instrumentInstanceId, parameterId: 'synth.filterCutoffHz', descriptor: { id: parameterId, label: 'Freq', group: 'Instrument', device: 'Synth', owner: 'synth', targetKinds: ['track'], min: 20, max: 20000, defaultValue: 12000, scale: 'log', unit: 'hz' }, toLive: (value) => value },
    value: 800,
  }

  follower.move(move)
  flush()
  expect(display()).toBe(800)

  fire()
  await saved
  await Promise.resolve()
  const after = await readMappedSaveProject(control)

  if (after.instrument?.kind !== 'synth') throw new Error('The track plays no Synth.')
  setRow(after.instrument.params)
  flush()
  await state.flushPending()

  expect(held.size).toBe(0)
  expect(display()).toBe(800)
  expect(state.params()?.filter.frequencyHz).toBe(800)
  expect(writes).toEqual([])
})
