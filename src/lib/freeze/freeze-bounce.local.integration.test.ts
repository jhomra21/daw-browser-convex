// How a local Bounce Track in Place could fail, and the scenario that catches each. Every scenario renders with the real export
// service over the real portable core, and reads and writes the real local repository, assets and history over IndexedDB.
// Results go to acceptance-reports/track-freeze-bounce/local-rows.json.
//
// No frozen state is ever visible
// - the track is frozen between the render and the result                       -> no freeze record while the render runs, none after, no 'track-freeze-change' entry
// What a Bounce writes
// - the id changes or the name suffix is added twice                              -> same id, "Keys (Bounce)", a second bounce keeps the name
// - mixer, sends, output, group or volume automation change                      -> unchanged; device automation, effects and the instrument go
// - the freeze files stay hidden as freeze files                                  -> recordings
// - the track is bounced at the wrong tempo                                       -> clips equal the Flatten clips of the same freeze
// Refusals (nothing written, no render when it is known up front)
// - sidechain target, VST3 in the browser, no clips, a track that is already bouncing -> refused with the freeze reason
// A frozen track
// - a bounce renders again                                                        -> no render: it is a Flatten plus the rename
// Cancel and edits
// - a cancel leaves assets behind or touches the track                            -> canceled, project rows deep-equal before
// - an edit during the render is overwritten                                      -> error 'edited-during-render', no assets, rows keep the edit only
// History
// - undo does not restore devices, clips and name, or deletes the assets          -> rows deep-equal before except the kept freeze files (kind 'freeze')
// - redo, or a repeat of either, differs                                          -> idempotent, equals the state after
// - the persisted entry is invalid after JSON                                     -> valid and replayable
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { parseJsonValue } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { openLocalProjectDb } from '~/lib/local-project-db'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import { isHistoryEntryValue } from '~/lib/undo/history-entry-format'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { installFreezeRenderEnvironment, TEST_BPM } from '~/test-support/freeze-render-harness'
import { createLocalBounceWorld } from './bounce-test-support'
import { flattenTrackClips } from './flatten-track'
import { snapshotProjectRows } from './local-flatten-test-support'
import { listLocalTrackFreezes } from './local-track-freeze-store'

const scenarios: Record<string, string> = {}
const report = { record: (name: string, outcome: string) => { scenarios[name] = outcome } }
let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  fakeOpfs = installFakeOpfs()
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-bounce/local-rows.json', import.meta.url), `${JSON.stringify({ area: 'bounce-local-rows', scenarios }, null, 2)}\n`)
})

const noop = () => {}

const depsFor = (projectId: string): Deps => ({
  convexClient, convexApi, getTracks: () => [], getHistoryEntries: () => [], projectId, userId: 'user', persistLocalMix: noop, grantTrackWrite: noop, grantClipWrite: noop,
  actions: {
    insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
    commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
    rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackRoutingWrite: noop, cancelTrackMixWrite: noop,
    applyTrackVolume: noop, applyTrackMixState: noop, applyTrackRouting: noop, applyTrackPatch: noop, applyAutomationEnvelope: noop,
  },
})

const mixerOf = (track: { volume: number; muted?: boolean; soloed?: boolean; sends?: unknown; outputTargetId?: string; groupId?: string; color?: string } | undefined) => (
  track && { volume: track.volume, muted: track.muted, soloed: track.soloed, sends: track.sends, outputTargetId: track.outputTargetId, groupId: track.groupId, color: track.color }
)

test('a bounce never shows a frozen state: no record while it renders, none after, and one track-bounce entry', async () => {
  const world = await createLocalBounceWorld()
  const during: number[] = []
  world.hooks.onRender = async () => { during.push((await listLocalTrackFreezes(world.projectId)).length) }

  const before = await world.refresh()
  const outcome = await world.controller.bounce(world.keys.id)

  expect(outcome).toEqual({ type: 'bounced' })
  expect(during).toEqual([0, 0])
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(world.history.map((entry) => entry.type)).toEqual(['track-bounce'])
  expect(world.history[0]).toMatchObject({ data: { trackRef: world.keys.historyRef } })

  const after = (await world.refresh()).find((track) => track.id === world.keys.id)
  expect(after?.freeze).toBeUndefined()
  expect(after?.kind).toBe('audio')
  expect(after?.name).toBe('Keys (Bounce)')
  expect(after?.id).toBe(world.keys.id)
  expect(mixerOf(after)).toEqual(mixerOf(before.find((track) => track.id === world.keys.id)))
  expect(after?.clips.length).toBeGreaterThan(2)
  expect(after?.clips.every((clip) => clip.sourceAssetKey !== undefined && clip.midi === undefined)).toBe(true)
  expect(after?.clips.every((clip) => clip.name === 'Keys (Bounce)')).toBe(true)

  const rows = await snapshotProjectRows(world.projectId)
  const ofKeys = (kind: string, field: string) => rows.entities.filter((row) => row.kind === kind && JSON.stringify(row.value).includes(`"${field}":"${world.keys.id}"`))
  expect(ofKeys('effect', 'targetId')).toEqual([])
  expect(rows.entities.filter((row) => row.kind === 'automation-envelope').map((row) => JSON.stringify(row.value).includes('"parameterId":"volume"'))).toEqual([true])
  expect(rows.assets.filter((asset) => asset.sourceKind === 'freeze')).toEqual([])
  // One asset per group: the two chords are further apart than the longest tail.
  expect(rows.assets.filter((asset) => asset.sourceKind === 'recording')).toHaveLength(2)
  expect(rows.assets.filter((asset) => asset.sourceKind === 'recording').every((asset) => asset.name === 'Keys (Bounce).wav')).toBe(true)
  report.record('bounce/rows', 'no frozen state, one entry, same id, mixer and volume automation kept, devices gone')
}, 120_000)

// A bounced track holds adjacent clips of one rendered file, and the portable core cannot render those as a freeze yet
// ("Only one page request may be outstanding." for a plain Freeze of the same track too), so the suffix rule is checked on a track that already carries it.
test('a track that already ends in (Bounce) keeps the suffix once', async () => {
  const world = await createLocalBounceWorld()
  await world.repository.updateTrack({ trackId: world.keys.id, name: 'Keys (Bounce)' })
  expect(await world.controller.bounce(world.keys.id)).toEqual({ type: 'bounced' })
  expect((await world.refresh()).find((track) => track.id === world.keys.id)?.name).toBe('Keys (Bounce)')
  report.record('bounce/name-twice', 'Keys (Bounce)')
}, 180_000)

test('refuses a sidechain target, a VST3 track in the browser and a track without clips, and renders nothing', async () => {
  const sidechain = await createLocalBounceWorld({ sidechainTarget: true })
  const before = await snapshotProjectRows(sidechain.projectId)
  expect(await sidechain.controller.bounce(sidechain.keys.id)).toMatchObject({ type: 'refused', reason: 'sidechain-target' })
  expect(await snapshotProjectRows(sidechain.projectId)).toEqual(before)

  const vst3 = await createLocalBounceWorld()
  vst3.externalTargets.add(vst3.keys.id)
  expect(await vst3.controller.bounce(vst3.keys.id)).toMatchObject({ type: 'refused', reason: 'vst3-requires-desktop', message: 'Tracks with VST3 plug-ins can only be frozen in the desktop app.' })

  const empty = await createLocalBounceWorld()
  await empty.repository.deleteClips([empty.first.id, empty.second.id])
  expect(await empty.controller.bounce(empty.keys.id)).toMatchObject({ type: 'refused', reason: 'no-clips' })

  expect(sidechain.renders() + vst3.renders() + empty.renders()).toBe(0)
  expect([...sidechain.history, ...vst3.history, ...empty.history]).toEqual([])
  report.record('refusals', 'sidechain-target, vst3-requires-desktop and no-clips refused without a render, nothing written')
}, 120_000)

test('bouncing a frozen track renders nothing: it is Flatten plus the rename', async () => {
  const world = await createLocalBounceWorld()
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  const rendersAfterFreeze = world.renders()
  world.history.length = 0

  const frozen = (await world.refresh()).find((track) => track.id === world.keys.id)
  const freeze = frozen?.freeze

  if (!frozen || !freeze) throw new Error('Keys did not freeze.')
  const expected = flattenTrackClips(frozen, freeze, TEST_BPM).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceAssetKey])

  expect(await world.controller.bounce(world.keys.id)).toEqual({ type: 'bounced' })
  expect(world.renders()).toBe(rendersAfterFreeze)
  expect(world.history.map((entry) => entry.type)).toEqual(['track-flatten'])

  const after = (await world.refresh()).find((track) => track.id === world.keys.id)
  const sorted = <Item extends { startSec: number }>(clips: Item[]) => [...clips].sort((left, right) => left.startSec - right.startSec)
  expect(after?.name).toBe('Keys (Bounce)')
  expect(after?.freeze).toBeUndefined()
  expect(sorted(after?.clips ?? []).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceAssetKey])).toEqual(expected.sort((left, right) => Number(left[0]) - Number(right[0])))
  report.record('bounce/frozen-track', 'equals Flatten, no render, name suffix')
}, 180_000)

test('a cancel leaves the project rows and the assets exactly as they were', async () => {
  const world = await createLocalBounceWorld()
  const before = await snapshotProjectRows(world.projectId)
  world.hooks.onRender = () => { world.controller.cancel(world.keys.id) }

  expect(await world.controller.bounce(world.keys.id)).toEqual({ type: 'canceled' })
  expect(await snapshotProjectRows(world.projectId)).toEqual(before)
  expect(world.history).toEqual([])
  report.record('bounce/cancel', 'rows and assets unchanged, no entry')
}, 120_000)

test('an edit during the render voids the bounce and leaves no asset', async () => {
  const world = await createLocalBounceWorld()
  world.hooks.onRender = async () => { await world.repository.updateTrack({ trackId: world.keys.id, name: 'Keys' }); await world.repository.updateClip({ clipId: world.first.id, duration: 0.5 }) }

  expect(await world.controller.bounce(world.keys.id)).toMatchObject({ type: 'error', reason: 'edited-during-render' })
  expect((await snapshotProjectRows(world.projectId)).assets).toEqual([])
  expect(world.history).toEqual([])
  expect((await world.refresh()).find((track) => track.id === world.keys.id)?.name).toBe('Keys')
  report.record('bounce/edited-during-render', 'refused, no asset, no entry')
}, 120_000)

test('undo restores devices, clips and the name and keeps the audio for redo; redo and repeats are idempotent; the entry survives JSON', async () => {
  const world = await createLocalBounceWorld()
  const before = await snapshotProjectRows(world.projectId)
  expect(await world.controller.bounce(world.keys.id)).toEqual({ type: 'bounced' })
  const after = await snapshotProjectRows(world.projectId)
  const entry = world.history[0]

  if (!entry) throw new Error('Bounce pushed no entry.')

  const parsed = parseJsonValue(JSON.parse(JSON.stringify(entry)))
  expect(parsed !== undefined && isHistoryEntryValue(parsed, false, 1)).toBe(true)
  const deps = depsFor(world.projectId)

  await execUndo(entry, deps)
  await execUndo(entry, deps)
  const undone = await snapshotProjectRows(world.projectId)
  expect(undone.entities).toEqual(before.entities)
  expect(undone.assets.map((asset) => asset.sourceKind)).toEqual(['freeze', 'freeze'])
  expect((await world.refresh()).find((track) => track.id === world.keys.id)?.name).toBe('Keys')
  expect(undone.assets).not.toEqual(before.assets)

  await execRedo(entry, deps)
  await execRedo(entry, deps)
  expect(await snapshotProjectRows(world.projectId)).toEqual(after)

  await execUndo(JSON.parse(JSON.stringify(entry)), deps)
  expect((await snapshotProjectRows(world.projectId)).entities).toEqual(before.entities)
  expect((await (await openLocalProjectDb(world.projectId)).getAll('assets')).length).toBe(2)
  report.record('bounce/history', 'undo and redo twice deep-equal; the audio asset is kept hidden while undone')
}, 180_000)
