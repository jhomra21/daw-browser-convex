import { expect, test } from 'bun:test'
import { projectSnapshotSchemaV2 } from '@daw-browser/control'
import { createDefaultEqParams, externalAutomationParameterId, type ProjectMidiMapping } from '@daw-browser/shared'
import { mappingRows } from './midi-mapping-edit'

const bandId = createDefaultEqParams().bands[0]?.id ?? ''

const snapshot = (midiMappings: ProjectMidiMapping[]) => projectSnapshotSchemaV2.parse({
  version: 'v2',
  project: { id: 'p', name: 'P', revision: 1, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 }, loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 0 },
  tracks: [{ id: 'track-1', name: 'Keys', index: 0, kind: 'audio', channelRole: 'track', volume: 0.8, muted: false, soloed: false, sends: [], collapsed: false }],
  clips: [],
  processors: [
    {
      id: 'vst-row', target: { trackId: 'track-1' }, instanceId: 'vst-1', index: 0,
      processor: { kind: 'external-vst3', params: { identity: { name: 'Plugin', vendor: 'V', classId: 'c', role: 'effect' }, bypassed: false, parameterOverrides: {}, parameters: [{ id: 7, readOnly: false }] } },
    },
    { id: 'eq-row', target: { trackId: 'track-1' }, instanceId: 'eq-1', index: 1, processor: { kind: 'eq', params: createDefaultEqParams() } },
  ],
  automation: [],
  sidechains: [],
  assets: [],
  assetFolders: [],
  midiMappings,
})

const mapping = (id: string, processorInstanceId: string, parameterId: string): ProjectMidiMapping => (
  { id, source: { kind: 'cc', controller: 1 }, target: { trackId: 'track-1', processorInstanceId, parameterId }, outputMin: 0, outputMax: 1 }
)

test('a mapping is unresolved when the plugin no longer lists its parameter or the EQ no longer has its band', () => {
  const rows = mappingRows(snapshot([
    mapping('vst-listed', 'vst-1', externalAutomationParameterId('vst-1', 7)),
    mapping('vst-gone', 'vst-1', externalAutomationParameterId('vst-1', 9)),
    mapping('band-kept', 'eq-1', `eq.${bandId}.gainDb`),
    mapping('band-gone', 'eq-1', 'eq.removed.gainDb'),
  ]))

  expect(Object.fromEntries(rows.map((row) => [row.mapping.id, row.resolved]))).toEqual({
    'vst-listed': true, 'vst-gone': false, 'band-kept': true, 'band-gone': false,
  })
})
