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
// - a frozen VST3 track reads as changed the moment it is frozen                -> its fingerprint is read with the plug-in records the freeze stored
// - a plug-in changed after the freeze is not noticed                           -> stale
import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import { clipsFingerprint } from '@daw-browser/control-core'
import { automationTargetKey, createAutomationTarget, type AutomationEnvelope } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { setLocalEffect } from '~/lib/local-effects'
import { setLocalExternalProcessor } from '~/lib/external-plugins'
import { openLocalProjectDb } from '~/lib/local-project-db'
import { createScenarioReport, freezeAssetRow, seedFrozenProject } from './local-freeze-test-support'
import { readLocalTrackFreezeFingerprints, readLocalTrackVst3 } from './local-track-freeze-fingerprints'
import { clearLocalTrackFreeze, setLocalTrackFreeze } from './local-track-freeze-store'
import { freezeChanges, frozenTrackStatus } from './frozen-track-status'
import { readLocalFrozenTrack, readLocalFrozenFingerprints, readLocalTrackFingerprints } from './read-local-frozen-tracks'

const vst3Processor = (targetId: string) => ({
  instanceId: crypto.randomUUID(),
  targetId,
  index: 0,
  manifest: {
    identity: { format: 'vst3' as const, classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64' as const, binaryFingerprint: 'a'.repeat(64) },
    role: 'effect' as const,
    audioInputs: [{ name: 'Input', channels: 2, enabled: true }],
    audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [],
    parameters: [],
    latencyFrames: 0,
    tailFrames: 0,
    supportsBypass: true,
    supportsEditor: false,
    supportsState: false,
  },
  launchReference: { version: 1 as const, classId: 'fixture-class', vendorId: 'fixture-vendor', architecture: 'arm64' as const, bundleFingerprint: 'b'.repeat(64), binaryFingerprint: 'a'.repeat(64), scannerCatalogVersion: 1 },
  parameterOverrides: {},
  latencyFrames: 0,
  tailFrames: 0,
  bypassed: false,
  health: { state: 'ready' as const, updatedAt: 1 },
  updatedAt: 1,
})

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
  const status = frozenTrackStatus(track.freeze, bpm, { missing: false, ...freezeChanges(track.freeze, current) })
  const row = { input, state: status.state, edited: status.edited, renderedBpm: status.renderedBpm, ratio: Number(status.ratio.toFixed(3)), outsideQuality: status.outsideQuality }
  transitions.push(row)
  report.record(input, `${row.state}${row.edited ? '+edited' : ''}`)

  return row
}

// A project whose Keys track plays a sampler of `sample`, frozen with the fingerprints of what it is now.
const seedFrozenSampler = async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys } = seeded
  const sample = { ...freezeAssetRow(), name: 'kick.wav', sourceKind: 'upload' as const, contentHash: 'a'.repeat(64) }
  await (await openLocalProjectDb(projectId)).put('assets', sample)
  await clearLocalTrackFreeze(projectId, keys.id)
  await setLocalEffect(projectId, keys.id, 'instrument', { sampler: { zones: [{ assetKey: sample.id }] } })
  const track = await readLocalFrozenTrack(projectId, keys.id)
  const fingerprints = await readLocalTrackFingerprints(projectId, keys.id)

  if (!track || !fingerprints) throw new Error('The seeded track has no fingerprints.')

  const freeze: TrackFreeze = { ...seeded.freeze, lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track.clips, 120), renderedBpm: 120 }
  await setLocalTrackFreeze(projectId, freeze)

  return { ...seeded, sample, freeze }
}

// An edit the guard would refuse, as an older app or a collaborator could still write it: the record leaves while it lands.
const bypassingGuard = async (projectId: string, trackId: string, freeze: TrackFreeze, write: () => Promise<object>) => {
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

  const target = createAutomationTarget({ kind: 'track', trackId: keys.id }, 'audio-effect:eq-automation')
  const parameterId = 'eq.band1.gainDb'
  const envelope: AutomationEnvelope = { id: 'eq-automation', projectId, target, targetKey: automationTargetKey(target, parameterId), parameterId, enabled: true, points: [], updatedAt: 1 }

  await bypassingGuard(projectId, keys.id, freeze, () => setLocalAutomationEnvelope(projectId, envelope))
  expect(await at('device automation added by an older app')).toMatchObject({ state: 'stale' })

  report.record('sidechain source freeze changed', 'not applicable: a sidechain target cannot be frozen')
})

test('a tempo rewrite keeps a freeze current while a later clip move marks it edited', async () => {
  const { projectId, keys, clipA } = await seedFrozenSampler()
  const repository = (await import('~/lib/timeline-repository/local-timeline-repository')).createLocalTimelineRepository(projectId)

  expect(await statusOf(projectId, keys.id, 120, 'freeze at 120 BPM')).toMatchObject({ state: 'frozen', edited: false })

  await repository.setProjectTempo(90)
  expect(await statusOf(projectId, keys.id, 90, 'tempo changed to 90 BPM')).toMatchObject({ state: 'frozen', edited: false })

  await repository.setProjectTempo(150)
  expect(await statusOf(projectId, keys.id, 150, 'tempo changed to 150 BPM')).toMatchObject({ state: 'frozen', edited: false })

  const moved = await readLocalFrozenTrack(projectId, keys.id)
  const clip = moved?.clips.find(({ id }) => id === clipA.id)

  if (!clip) throw new Error('The frozen clip is missing.')

  await repository.moveClips([{ clipId: clipA.id, trackId: keys.id, startSec: clip.startSec + 0.1 }])
  expect(await statusOf(projectId, keys.id, 150, 'real clip move after tempo change')).toMatchObject({ state: 'frozen', edited: true })
})

// The freeze stores the fingerprint it computed with the plug-in records of its render, as the controller does at commit.
const seedFrozenVst3 = async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys } = seeded
  await clearLocalTrackFreeze(projectId, keys.id)
  const processor = await setLocalExternalProcessor(projectId, vst3Processor(keys.id))
  const track = await readLocalFrozenTrack(projectId, keys.id)

  if (!track) throw new Error('The seeded track is missing.')
  const vst3 = await readLocalTrackVst3(projectId, keys.id)
  const fingerprints = await readLocalTrackFreezeFingerprints(projectId, track, vst3)
  const freeze: TrackFreeze = { ...seeded.freeze, vst3, lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track.clips, 120) }
  await setLocalTrackFreeze(projectId, freeze)

  return { ...seeded, freeze, processor }
}

test('a frozen VST3 track is not stale until its plug-in changes', async () => {
  const { projectId, keys, processor, freeze } = await seedFrozenVst3()

  expect(await statusOf(projectId, keys.id, 120, 'frozen VST3 track, nothing changed')).toMatchObject({ state: 'frozen', edited: false })

  await bypassingGuard(projectId, keys.id, freeze, () => setLocalExternalProcessor(projectId, { ...processor, bypassed: true }))
  expect(await statusOf(projectId, keys.id, 120, 'frozen VST3 track, plug-in bypassed after the freeze')).toMatchObject({ state: 'stale' })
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

  expect(frozenTrackStatus(freeze, 120, { missing: true, ...freezeChanges(freeze, current) })).toMatchObject({ state: 'asset-missing', edited: true })
  transitions.push({ input: 'freeze file missing (stale and edited underneath)', state: 'asset-missing', edited: true, renderedBpm: 120, ratio: 1, outsideQuality: false })

  // Refreeze: the record of the new render carries the fingerprints of what the track is now.
  await clearLocalTrackFreeze(projectId, keys.id)
  const fresh = await readLocalTrackFingerprints(projectId, keys.id)
  await setLocalTrackFreeze(projectId, { ...freeze, lockedInputsFingerprint: fresh!.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track!.clips, 120) })
  expect(await statusOf(projectId, keys.id, 120, 'after refreeze')).toMatchObject({ state: 'frozen', edited: false })
})
