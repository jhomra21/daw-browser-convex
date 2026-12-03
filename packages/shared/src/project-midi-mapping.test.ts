import { expect, test } from 'bun:test'
import {
  MAX_PROJECT_MIDI_MAPPINGS,
  projectMidiMappingSchema,
  projectMidiMappingsSchema,
  type ProjectMidiMapping,
} from './project-midi-mapping'

const mapping = (overrides: Partial<ProjectMidiMapping> = {}) => ({
  id: 'mapping-1',
  source: { kind: 'cc', controller: 7 },
  target: { trackId: 'track-1', parameterId: 'volume' },
  outputMin: 0,
  outputMax: 1,
  ...overrides,
} satisfies ProjectMidiMapping)

test('accepts every source kind with and without a channel', () => {
  const sources = [
    { kind: 'cc', controller: 1, channel: 16 },
    { kind: 'pitch-bend' },
    { kind: 'channel-pressure', channel: 1 },
    { kind: 'poly-pressure', pitch: 60 },
    { kind: 'poly-pressure' },
    { kind: 'note', pitch: 36, channel: 10 },
    { kind: 'note', pitch: 127 },
  ] satisfies ProjectMidiMapping['source'][]

  for (const source of sources) expect(projectMidiMappingSchema.safeParse(mapping({ source })).success).toBe(true)
})

test('rejects out-of-range or unknown sources', () => {
  for (const source of [
    { kind: 'cc', controller: 128 },
    { kind: 'cc', controller: 1, channel: 0 },
    { kind: 'note' },
    { kind: 'note', pitch: 128 },
    { kind: 'note', pitch: 60, controller: 1 },
    { kind: 'program-change' },
  ]) expect(projectMidiMappingSchema.safeParse({ ...mapping(), source }).success).toBe(false)
})

test('targets a track or the master, optionally through a processor instance', () => {
  const targets = [
    { trackId: 'track-1', parameterId: 'volume' },
    { master: true, parameterId: 'volume' },
    { trackId: 'track-1', processorInstanceId: 'fx-1', parameterId: 'reverb.mix' },
    { trackId: 'track-1', processorInstanceId: 'vst-1', parameterId: 'vst3:vst-1:42' },
  ] satisfies ProjectMidiMapping['target'][]

  for (const target of targets) expect(projectMidiMappingSchema.safeParse(mapping({ target })).success).toBe(true)

  for (const target of [
    { parameterId: 'volume' },
    { trackId: 'track-1', master: true, parameterId: 'volume' },
    { master: false, parameterId: 'volume' },
    { trackId: 'track-1' },
    { trackId: '', parameterId: 'volume' },
  ]) expect(projectMidiMappingSchema.safeParse({ ...mapping(), target }).success).toBe(false)
})

test('allows an inverted output range but only finite endpoints', () => {
  expect(projectMidiMappingSchema.safeParse(mapping({ outputMin: 1, outputMax: 0 })).success).toBe(true)
  expect(projectMidiMappingSchema.safeParse(mapping({ outputMin: Number.NaN })).success).toBe(false)
  expect(projectMidiMappingSchema.safeParse(mapping({ outputMax: Number.POSITIVE_INFINITY })).success).toBe(false)
})

test('keeps several mappings on one source or one parameter, but rejects a repeated id', () => {
  const sameSource = [mapping({ id: 'a' }), mapping({ id: 'b', target: { trackId: 'track-2', parameterId: 'volume' } })]
  const sameParameter = [mapping({ id: 'a' }), mapping({ id: 'b', source: { kind: 'note', pitch: 60 } })]

  expect(projectMidiMappingsSchema.parse(sameSource)).toEqual(sameSource)
  expect(projectMidiMappingsSchema.parse(sameParameter)).toEqual(sameParameter)
  expect(projectMidiMappingsSchema.safeParse([mapping({ id: 'a' }), mapping({ id: 'a', outputMin: 0.5 })]).success).toBe(false)
})

test('bounds the number of mappings in a project', () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => mapping({ id: `mapping-${index}` }))

  expect(projectMidiMappingsSchema.safeParse(many(MAX_PROJECT_MIDI_MAPPINGS)).success).toBe(true)
  expect(projectMidiMappingsSchema.safeParse(many(MAX_PROJECT_MIDI_MAPPINGS + 1)).success).toBe(false)
})
