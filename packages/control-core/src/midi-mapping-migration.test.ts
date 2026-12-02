import { expect, test } from 'bun:test'
import { automationRatioToValue, getAutomationParameterDescriptor, MAX_PROJECT_MIDI_MAPPINGS, type ProjectMidiMapping } from '@daw-browser/shared'
import { planLegacyMidiMappingMigration } from './midi-mapping-migration'

const legacy = (id: string, parameterId = 'volume', effectInstanceId?: string) => ({
  id,
  source: { kind: 'cc' as const, controller: 7 },
  target: effectInstanceId === undefined ? { parameterId } : { parameterId, effectInstanceId },
  outputMin: 0,
  outputMax: 1,
})

const mappingWithRange = (id: string, outputMin: number, outputMax: number, parameterId = 'volume') => ({
  ...legacy(id, parameterId),
  outputMin,
  outputMax,
})

const clip = (id: string, trackId: string, mappings: ReturnType<typeof legacy>[]) => ({ id, trackId, midi: { mappings } })

const stored = (id: string, trackId: string, parameterId = 'volume'): ProjectMidiMapping => ({
  id,
  source: { kind: 'cc', controller: 7 },
  target: { trackId, parameterId },
  outputMin: 0,
  outputMax: 1,
})

test('legacy-midi-mappings-migrate-once-to-project: keeps IDs, targets the clip track and its effect, and lists the cleared clips', () => {
  const plan = planLegacyMidiMappingMigration({
    clips: [clip('clip-b', 'track-2', [legacy('b', 'mix', 'effect-1')]), clip('clip-a', 'track-1', [legacy('a')]), clip('clip-empty', 'track-1', [])],
    midiMappings: [],
  })

  const volume = getAutomationParameterDescriptor('volume')

  if (!volume) throw new Error('The volume parameter has no descriptor.')
  expect(plan.midiMappings).toEqual([
    { ...stored('a', 'track-1'), outputMin: volume.min, outputMax: volume.max },
    { ...stored('b', 'track-2', 'mix'), target: { trackId: 'track-2', parameterId: 'mix', processorInstanceId: 'effect-1' } },
  ])

  expect(plan.migratedClipIds).toEqual(['clip-a', 'clip-b'])

  const again = planLegacyMidiMappingMigration({
    clips: [clip('clip-a', 'track-1', [legacy('a')])],
    midiMappings: plan.midiMappings,
  })

  expect(again.midiMappings).toEqual(plan.midiMappings)
})

test('legacy mapping ratios migrate to parameter units, including inverted and logarithmic ranges', () => {
  const volume = getAutomationParameterDescriptor('volume')
  const frequency = getAutomationParameterDescriptor('delay.filterHz')

  expect(volume).toBeDefined()
  expect(frequency).toBeDefined()

  if (!volume || !frequency) return

  const plan = planLegacyMidiMappingMigration({
    clips: [clip('clip-a', 'track-1', [
      mappingWithRange('volume', 0, 1),
      mappingWithRange('inverted-volume', 1, 0),
      mappingWithRange('frequency', 0, 0.5, 'delay.filterHz'),
      mappingWithRange('unresolved', 0, 1, 'unknown.parameter'),
    ])],
    midiMappings: [],
  })

  expect(plan.midiMappings.find((mapping) => mapping.id === 'volume')).toMatchObject({
    outputMin: volume.min,
    outputMax: volume.max,
  })
  expect(plan.midiMappings.find((mapping) => mapping.id === 'inverted-volume')).toMatchObject({
    outputMin: volume.max,
    outputMax: volume.min,
  })
  expect(plan.midiMappings.find((mapping) => mapping.id === 'frequency')?.outputMax).toBeCloseTo(
    automationRatioToValue(frequency, 0.5),
  )
  expect(plan.midiMappings.find((mapping) => mapping.id === 'unresolved')).toMatchObject({ outputMin: 0, outputMax: 1 })
})

test('legacy-midi-mapping-id-conflict-preserves-source: identical duplicates collapse, a conflicting duplicate gets a deterministic new ID, fan-in stays', () => {
  const input = {
    clips: [
      clip('clip-1', 'track-1', [legacy('same'), legacy('conflict'), legacy('fan-a'), legacy('fan-b')]),
      clip('clip-2', 'track-1', [legacy('same'), legacy('conflict', 'pan')]),
      clip('clip-3', 'track-2', [legacy('same')]),
    ],
    midiMappings: [],
  }

  const plan = planLegacyMidiMappingMigration(input)

  expect(plan.midiMappings.map((mapping) => mapping.id)).toEqual([
    'conflict', 'conflict~clip-2', 'fan-a', 'fan-b', 'same', 'same~clip-3',
  ])

  expect(plan.midiMappings.find((mapping) => mapping.id === 'conflict~clip-2')?.target.parameterId).toBe('pan')
  expect(plan.midiMappings.filter((mapping) => 'trackId' in mapping.target && mapping.target.parameterId === 'volume')).toHaveLength(5)
  expect(planLegacyMidiMappingMigration(input)).toEqual(plan)
})

test('a conflict with a mapping already in the project renames the clip mapping and the project mapping stays untouched', () => {
  const plan = planLegacyMidiMappingMigration({
    clips: [clip('clip-1', 'track-1', [legacy('a', 'pan')])],
    midiMappings: [stored('a', 'track-1')],
  })

  expect(plan.midiMappings.map((mapping) => mapping.id)).toEqual(['a', 'a~clip-1'])
  expect(plan.midiMappings[0]).toEqual(stored('a', 'track-1'))
})

test('refuses to exceed the project mapping limit', () => {
  const clips = Array.from({ length: MAX_PROJECT_MIDI_MAPPINGS + 1 }, (_, index) => clip(`clip-${index}`, 'track-1', [legacy(`m-${index}`)]))

  expect(() => planLegacyMidiMappingMigration({ clips, midiMappings: [] })).toThrow('limit')
})
