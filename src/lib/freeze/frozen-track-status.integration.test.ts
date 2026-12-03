// How a frozen track's status could be wrong, and the scenario that catches each. Every scenario runs the real local repository,
// effect, asset and fingerprint code over IndexedDB; the status after each input is toggled goes to
// acceptance-reports/track-freeze-status/status-transitions.json (the table of the plan's section 2.6).
//
// - a changed sampler sample or device leaves the badge saying plain "frozen"   -> stale
// - a device or automation edit that bypassed the guard (older app, collaborator) -> stale
// - a clip edit marks the freeze stale instead of edited                         -> edited and not stale
// - a mixer edit (volume) is read as a locked input or a clip edit               -> still frozen, not edited
// - a tempo change is read as an edit                                            -> not stale, the rendered tempo and ratio change, a warning outside 0.75x to 1.33x
// - a time signature change reaches the status                                   -> the status has no such input, nothing changes
// - a missing freeze file is read as stale or frozen                             -> asset-missing, ahead of stale
// - a refreeze keeps the old flags                                               -> the new record clears stale and edited
import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import { clipsFingerprint } from '@daw-browser/control-core'
import { automationTargetKey, createAudioEffectInstanceId, type AutomationEnvelope } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { setLocalEffect } from '~/lib/local-effects'
import { createLocalAsset } from '~/lib/local-assets'
import { openLocalProjectDb } from '~/lib/local-project-db'
import { createScenarioReport, seedFrozenProject } from './local-freeze-test-support'
import { clearLocalTrackFreeze, setLocalTrackFreeze } from './local-track-freeze-store'
import { frozenTrackStatus } from './frozen-track-status'
import { readLocalFrozenTrack, readLocalFrozenFingerprints } from './read-local-frozen-tracks'

const report = createScenarioReport('status-transitions')

afterAll(() => Bun.write(
  new URL('../../../acceptance-reports/track-freeze-status/status-transitions.json', import.meta.url),
  `${JSON.stringify({ table: transitions }, null, 2)}\n`,
))

type Row = { input: string; state: string; edited: boolean; renderedBpm: number; ratio: number; outsideQuality: boolean }

const transitions: Row[] = []

const statusOf = async (projectId: string, trackId: string, bpm: number, input: string): Promise<Row> => {
  const track = await readLocalFrozenTrack(projectId, trackId)
  const current = (await readLocalFrozenFingerprints(projectId)).get(trackId)

  if (!track?.freeze) throw new Error('The track is not frozen.')
  const status = frozenTrackStatus(track.freeze, bpm, { missing: false, current })
  const row = { input, state: status.state, edited: status.edited, renderedBpm: status.renderedBpm, ratio: Number(status.ratio.toFixed(3)), outsideQuality: status.outsideQuality }
  transitions.push(row)
  report.record(input, `${row.state}${row.edited ? '+edited' : ''}`)

  return row
}

// A project whose Keys track plays a sampler of `sample`, frozen with the fingerprints of what it is now.
const seedFrozenSampler = async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys } = seeded
  const sample = await createLocalAsset({ projectId, file: new File([new Uint8Array(64)], 'kick.wav', { type: 'audio/wav' }), metadata: { sourceKind: 'upload', durationSec: 1, sampleRate: 48_000, channelCount: 2 } })
  await setLocalEffect(projectId, keys.id, 'instrument', { sampler: { zones: [{ assetKey: sample.id }] } })
  await clearLocalTrackFreeze(projectId, keys.id)
  const track = await readLocalFrozenTrack(projectId, keys.id)
  const fingerprints = (await readLocalFrozenFingerprints(projectId)).get(keys.id)

  if (!track || !fingerprints) throw new Error('The seeded track has no fingerprints.')

  const freeze: TrackFreeze = { ...seeded.freeze, lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track.clips), renderedBpm: 120 }
  await setLocalTrackFreeze(projectId, freeze)

  return { ...seeded, sample, freeze }
}

// An edit the guard would refuse, as an older app or a collaborator could still write it: the record leaves while it lands.
const bypassingGuard = async (projectId: string, trackId: string, freeze: TrackFreeze, write: () => Promise<unknown>) => {
  await clearLocalTrackFreeze(projectId, trackId)
  await write()
  await setLocalTrackFreeze(projectId, freeze)
}

test('each input toggled gives the status of the plan', async () => {
  const { projectId, keys, clipA, sample, freeze } = await seedFrozenSampler()
  const at = (input: string, bpm = 120) => statusOf(projectId, keys.id, bpm, input)

  expect(await at('frozen, nothing changed')).toMatchObject({ state: 'frozen', edited: false })
  expect(await at('tempo 132 BPM', 132)).toMatchObject({ state: 'frozen', edited: false, renderedBpm: 120, ratio: 1.1, outsideQuality: false })
  expect(await at('tempo 80 BPM', 80)).toMatchObject({ state: 'frozen', edited: false, ratio: 0.667, outsideQuality: true })
  expect(await at('time signature 3/4 (not an input of the status)')).toMatchObject({ state: 'frozen', edited: false })

  const db = await openLocalProjectDb(projectId)
  const { createLocalTimelineRepository } = await import('~/lib/timeline-repository/local-timeline-repository')
  await createLocalTimelineRepository(projectId).updateTrack({ trackId: keys.id, volume: 0.3 })
  expect(await at('mixer volume 0.3')).toMatchObject({ state: 'frozen', edited: false })

  await createLocalTimelineRepository(projectId).moveClips([{ clipId: clipA.id, trackId: keys.id, startSec: 3 }])
  expect(await at('clip moved')).toMatchObject({ state: 'frozen', edited: true })

  await createLocalTimelineRepository(projectId).moveClips([{ clipId: clipA.id, trackId: keys.id, startSec: clipA.startSec }])
  expect(await at('clip moved back')).toMatchObject({ state: 'frozen', edited: false })

  const asset = await db.get('assets', sample.id)
  await db.put('assets', { ...asset!, contentHash: '9'.repeat(64) })
  expect(await at('sampler sample replaced')).toMatchObject({ state: 'stale' })
  await db.put('assets', asset!)
  expect(await at('sampler sample restored')).toMatchObject({ state: 'frozen' })

  await bypassingGuard(projectId, keys.id, freeze, () => setLocalEffect(projectId, keys.id, 'eq', { low: 3 }))
  expect(await at('device added by an older app')).toMatchObject({ state: 'stale' })

  const envelope: AutomationEnvelope = {
    id: 'env', projectId, target: { kind: 'track', trackId: keys.id, effectInstanceId: createAudioEffectInstanceId() }, targetKey: automationTargetKey({ kind: 'track', trackId: keys.id }, 'low'),
    parameterId: 'low', enabled: true, points: [{ id: 'p', timeSec: 1, value: 0.5, interpolation: 'linear' }], updatedAt: 1,
  }

  await bypassingGuard(projectId, keys.id, freeze, () => setLocalAutomationEnvelope(projectId, envelope))
  expect(await at('device automation added by an older app')).toMatchObject({ state: 'stale' })

  report.record('sidechain source freeze changed', 'not applicable: a sidechain target cannot be frozen')
})

test('a missing file wins over stale, and a new record clears stale and edited', async () => {
  const { projectId, keys, clipA, freeze } = await seedFrozenSampler()
  const { createLocalTimelineRepository } = await import('~/lib/timeline-repository/local-timeline-repository')
  await createLocalTimelineRepository(projectId).moveClips([{ clipId: clipA.id, trackId: keys.id, startSec: 3 }])
  await bypassingGuard(projectId, keys.id, freeze, () => setLocalEffect(projectId, keys.id, 'eq', { low: 3 }))
  const stale = await statusOf(projectId, keys.id, 120, 'stale and edited')
  expect(stale).toMatchObject({ state: 'stale', edited: true })

  const track = await readLocalFrozenTrack(projectId, keys.id)
  const current = (await readLocalFrozenFingerprints(projectId)).get(keys.id)

  expect(frozenTrackStatus(freeze, 120, { missing: true, current })).toMatchObject({ state: 'asset-missing', edited: true })
  transitions.push({ input: 'freeze file missing (stale and edited underneath)', state: 'asset-missing', edited: true, renderedBpm: 120, ratio: 1, outsideQuality: false })

  // Refreeze: the record of the new render carries the fingerprints of what the track is now.
  await clearLocalTrackFreeze(projectId, keys.id)
  const fresh = (await readLocalFrozenFingerprints(projectId)).get(keys.id)
  await setLocalTrackFreeze(projectId, { ...freeze, lockedInputsFingerprint: fresh!.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track!.clips) })
  expect(await statusOf(projectId, keys.id, 120, 'after refreeze')).toMatchObject({ state: 'frozen', edited: false })
})
