import { expect, test } from 'bun:test'
import { z } from 'zod'
import { projectSnapshotSchemaV2, type ControlActionV1, type ProjectSnapshotV2 } from '@daw-browser/control'
import { controlApprovalRequirementV1, planControlRequestV1 } from './planner'

const persisted = (id: string) => ({ source: 'persisted', id }) satisfies { source: 'persisted'; id: string }

const track = (id: string, index: number, overrides: { channelRole?: 'group' | 'return' } = {}) => ({
  id, name: id, index, kind: 'audio', channelRole: 'track', volume: 0.8, muted: false, soloed: false, sends: [], collapsed: false, ...overrides,
})

const clip = (id: string, trackId: string) => ({ id, trackId, name: id, startSec: 0, duration: 4, leftPadSec: 0, bufferOffsetSec: 0, midiOffsetBeats: 0 })

const frozenRecord = {
  id: 'freeze-0',
  trackId: 'track-2',
  renderedBpm: 100,
  renderedWith: { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
  segments: [{ id: 'seg-0', assetId: 'freeze-asset-0', startSec: 0, durationSec: 8, sampleRate: 48_000, channelCount: 2 }],
  windows: [{ id: 'w0', segmentId: 'seg-0', contentOriginFileSec: 0, bodyEndFileSec: 4, tailEndFileSec: 5 }],
  clipWindowIds: { 'clip-2': 'w0' },
  fingerprints: { lockedInputs: 'locked-0', clips: 'clips-0' },
  vst3: [],
}

const base = (trackFreezes: unknown[] = []): ProjectSnapshotV2 => projectSnapshotSchemaV2.parse({
  version: 'v2',
  project: { id: 'project-1', name: 'Project', revision: 4, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 }, loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 0 },
  tracks: [
    track('track-1', 0),
    track('track-2', 1),
    track('group-1', 2, { channelRole: 'group' }),
    track('return-1', 3, { channelRole: 'return' }),
    track('empty-1', 4),
    track('target-1', 5),
  ],
  clips: [clip('clip-1', 'track-1'), clip('clip-2', 'track-2'), clip('clip-3', 'target-1')],
  processors: [],
  automation: [],
  sidechains: [{ sourceTrackId: 'track-1', targetTrackId: 'target-1', effectInstanceId: 'gate-1' }],
  assets: [],
  assetFolders: [],
  trackFreezes,
})

type FreezeSetAction = Extract<ControlActionV1, { kind: 'track.freeze.set' }>

const setAction = (overrides: Partial<FreezeSetAction> = {}): FreezeSetAction => ({
  kind: 'track.freeze.set',
  track: persisted('track-1'),
  freezeId: 'freeze-1',
  segments: [{ id: 'seg-1', asset: persisted('freeze-asset-1'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
  windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
  clipWindowIds: { 'clip-1': 'w1' },
  renderedBpm: 120,
  renderedWith: frozenRecord.renderedWith,
  fingerprints: { lockedInputs: 'locked', clips: 'clips' },
  ...overrides,
})

const plan = (snapshot: ProjectSnapshotV2, ...actions: ControlActionV1[]) => planControlRequestV1(snapshot, { projectId: 'project-1', actions })

const failure = (run: () => void) => {
  try {
    run()
  } catch (error) {
    return z.looseObject({ code: z.string() }).parse(error)
  }

  return undefined
}

test('track.freeze.set records the freeze on the track and needs no approval', () => {
  const planned = plan(base(), setAction())

  expect(planned.applied).toBe(true)
  expect(planned.snapshot.trackFreezes).toEqual([{
    id: 'freeze-1',
    trackId: 'track-1',
    renderedBpm: 120,
    renderedWith: frozenRecord.renderedWith,
    segments: [{ id: 'seg-1', assetId: 'freeze-asset-1', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { 'clip-1': 'w1' },
    fingerprints: { lockedInputs: 'locked', clips: 'clips' },
    vst3: [],
  }])

  expect(controlApprovalRequirementV1(planned, 'a'.repeat(64)).required).toBe(false)
})

test('setting the same freeze twice changes nothing the second time; a different freezeId replaces it', () => {
  const again = plan(base(), setAction(), setAction())
  expect(again.actions.map((entry) => entry.changed)).toEqual([true, false])

  const replaced = plan(base([frozenRecord]), setAction({ track: persisted('track-2'), clipWindowIds: { 'clip-2': 'w1' } }))
  expect(replaced.snapshot.trackFreezes.map((freeze) => freeze.id)).toEqual(['freeze-1'])
  expect(replaced.actions[0]?.changed).toBe(true)
})

test('track.freeze.clear removes the record and is a no-op on an unfrozen track', () => {
  const cleared = plan(base([frozenRecord]), { kind: 'track.freeze.clear', track: persisted('track-2') })
  expect(cleared.snapshot.trackFreezes).toEqual([])
  expect(cleared.actions[0]?.changed).toBe(true)
  expect(controlApprovalRequirementV1(cleared, 'a'.repeat(64)).required).toBe(false)

  expect(plan(base(), { kind: 'track.freeze.clear', track: persisted('track-1') }).applied).toBe(false)
})

test('preview rejects a track that cannot be frozen', () => {
  for (const id of ['group-1', 'return-1', 'empty-1', 'target-1']) {
    expect(failure(() => plan(base(), setAction({ track: persisted(id) })))).toMatchObject({ code: 'validation', actionIndex: 0 })
  }

  expect(failure(() => plan(base(), setAction({ track: persisted('missing') })))).toMatchObject({ code: 'not-found' })
})

test('preview rejects a freeze whose windows or clip windows point at nothing', () => {
  expect(failure(() => plan(base(), setAction({ windows: [{ id: 'w1', segmentId: 'seg-9', contentOriginFileSec: 0, bodyEndFileSec: 1, tailEndFileSec: 2 }] })))).toMatchObject({ code: 'validation' })
  expect(failure(() => plan(base(), setAction({ clipWindowIds: { 'clip-1': 'w9' } })))).toMatchObject({ code: 'validation' })
  expect(failure(() => plan(base(), setAction({ clipWindowIds: { 'clip-9': 'w1' } })))).toMatchObject({ code: 'validation' })
})

test('preview rejects duplicate ids and windows that run backwards', () => {
  const segment = setAction().segments[0]
  expect(failure(() => plan(base(), setAction({ segments: [segment, segment] })))).toMatchObject({ code: 'validation' })
  const window = setAction().windows[0]
  expect(failure(() => plan(base(), setAction({ windows: [window, window] })))).toMatchObject({ code: 'validation' })
  expect(failure(() => plan(base(), setAction({ windows: [{ ...window, bodyEndFileSec: 1, tailEndFileSec: 0.5 }] })))).toMatchObject({ code: 'validation' })
})

test('a track deleted in the same request takes its freeze with it', () => {
  const planned = plan(base([frozenRecord]), { kind: 'track.delete', track: persisted('track-2') })
  expect(planned.snapshot.trackFreezes).toEqual([])
})
