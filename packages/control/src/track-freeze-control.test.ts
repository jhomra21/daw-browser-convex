import { expect, test } from 'bun:test'
import {
  canonicalProjectSnapshotSchema,
  controlActionSchemaV1,
  controlCapabilitiesV1,
  controlCapabilitiesV2,
  localControlCapabilitiesV1,
  localControlCapabilitiesV2,
  projectCanonicalProjectSnapshotV1,
  projectSnapshotSchemaV1,
  projectSnapshotSchemaV2,
  recoveryCapturedPayloadSchemaV2,
} from './index'

const setAction = {
  kind: 'track.freeze.set',
  track: { source: 'persisted', id: 'track-1' },
  freezeId: 'freeze-1',
  segments: [{ id: 'seg-1', asset: { source: 'persisted', id: 'freeze-asset-1' }, startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 as const }],
  windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
  clipWindowIds: { 'clip-1': 'w1' },
  renderedBpm: 120,
  renderedWith: { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
  fingerprints: { lockedInputs: 'locked', clips: 'clips' },
}

const snapshotFreeze = {
  id: 'freeze-1',
  trackId: 'track-1',
  renderedBpm: 120,
  renderedWith: setAction.renderedWith,
  segments: [{ id: 'seg-1', assetId: 'freeze-asset-1', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 as const }],
  windows: setAction.windows,
  clipWindowIds: setAction.clipWindowIds,
  fingerprints: setAction.fingerprints,
  vst3: [],
}

const snapshot = {
  version: 'v2',
  project: { id: 'project-1', name: 'Project', revision: 1, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 }, loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 0 },
  tracks: [], clips: [], processors: [], automation: [], sidechains: [], assets: [], assetFolders: [],
}

test('track.freeze.set and track.freeze.clear parse; malformed freezes do not', () => {
  expect(controlActionSchemaV1.safeParse(setAction).success).toBe(true)
  expect(controlActionSchemaV1.safeParse({ kind: 'track.freeze.clear', track: { source: 'persisted', id: 'track-1' } }).success).toBe(true)
  expect(controlActionSchemaV1.safeParse({ ...setAction, segments: [] }).success).toBe(false)
  expect(controlActionSchemaV1.safeParse({ ...setAction, segments: [{ ...setAction.segments[0], asset: { source: 'client', clientRef: 'x' } }] }).success).toBe(false)
  expect(controlActionSchemaV1.safeParse({ ...setAction, segments: [{ ...setAction.segments[0], channelCount: 3 }] }).success).toBe(false)
  expect(controlActionSchemaV1.safeParse({ ...setAction, extra: true }).success).toBe(false)
  expect(controlActionSchemaV1.safeParse({ ...setAction, fingerprints: { lockedInputs: 'locked' } }).success).toBe(false)
  expect(controlActionSchemaV1.safeParse({ ...setAction, segments: Array.from({ length: 65 }, (_, index) => ({ ...setAction.segments[0], id: `seg-${index}` })) }).success).toBe(false)
})

test('capabilities list both freeze kinds for cloud and local projects, and recovery supports them', () => {
  for (const capabilities of [controlCapabilitiesV1, controlCapabilitiesV2, localControlCapabilitiesV1, localControlCapabilitiesV2]) {
    expect(capabilities.actionKinds).toContain('track.freeze.set')
    expect(capabilities.actionKinds).toContain('track.freeze.clear')
    expect(capabilities.recovery.supportedKinds).toContain('track.freeze.clear')
    expect(capabilities.recovery.supportedKinds).toContain('track.freeze.set')
  }
})

test('the V2 snapshot carries trackFreezes and the V1 envelope does not', () => {
  expect(canonicalProjectSnapshotSchema.parse(snapshot).trackFreezes).toEqual([])
  const v2 = projectSnapshotSchemaV2.parse({ ...snapshot, trackFreezes: [snapshotFreeze] })
  expect(v2.trackFreezes).toEqual([snapshotFreeze])
  expect(projectSnapshotSchemaV2.safeParse({ ...snapshot, trackFreezes: [{ ...snapshotFreeze, extra: 1 }] }).success).toBe(false)
  const v1 = projectCanonicalProjectSnapshotV1(v2)
  expect('trackFreezes' in v1).toBe(false)
  expect(projectSnapshotSchemaV1.safeParse({ ...v1, trackFreezes: [snapshotFreeze] }).success).toBe(false)
})

test('freeze recoveries carry the record they restore', () => {
  for (const kind of ['track.freeze.clear', 'track.freeze.set']) {
    expect(recoveryCapturedPayloadSchemaV2.safeParse({ version: 2, kind, data: { trackId: 'track-1', freeze: snapshotFreeze } }).success).toBe(true)
  }

  expect(recoveryCapturedPayloadSchemaV2.safeParse({ version: 2, kind: 'track.freeze.set', data: { trackId: 'track-1', freeze: snapshotFreeze, replacedBy: 'freeze-2' } }).success).toBe(true)
  expect(recoveryCapturedPayloadSchemaV2.safeParse({ version: 2, kind: 'track.freeze.clear', data: { trackId: 'track-1' } }).success).toBe(false)
})
