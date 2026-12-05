// Move to cloud, end to end: a real local project (tracks, a group, audio and MIDI clips, effects, instruments, sends, a sidechain,
// automation, a MIDI mapping and a track frozen by a real render) is played into a Convex test backend through the move executor.
//
// How the move could go wrong, and the check that catches it
// - a cloud row differs from the local project                    -> the canonical V2 snapshots are equal through the id map, checked here again after the run
// - a crash leaves rows behind and the resume writes them again  -> forced failures after phases 3, 6 and 9 and lost responses inside phases; row counts equal a clean run
// - the move touches the local project                            -> entity, asset and project-state rows are identical before and after
// - cancel leaves a half-built project                            -> project, tracks and samples are gone and the journal is empty
// - a clip with no audio file lands as an empty clip              -> the move is refused before the first cloud write
// Not driven from convex-test: the audio upload goes to R2 through the worker, so these tests give the executor an upload port that
// writes the sample row the worker's finalize writes. Everything else runs the real Convex mutations.
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'
import { projectSnapshotSchemaV2, type ProjectSnapshotV2 } from '@daw-browser/control'
import {
  AUDIO_EFFECT_CONTRACTS,
  automationTargetKey,
  createDefaultArpeggiatorParams,
  createDefaultReverbParams,
  getAutomationParameterDescriptor,
  type AutomationEnvelope,
} from '@daw-browser/shared'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { createFloat32WavFile } from '~/lib/freeze/freeze-wav-fixture'
import { freezeKeys } from '~/lib/freeze/freeze-cloud-test-support'
import { assetCloudIdMappingRows } from '~/lib/local-cloud-id-map'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { createLocalControlService } from '~/lib/local-control/local-control-service'
import { LOCAL_MIDI_MAPPINGS_KEY } from '~/lib/local-control/local-control-midi-mappings'
import { createLocalAsset } from '~/lib/local-assets'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject, createLocalProjectEntityRow, exportLocalProjectRows, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { installFreezeRenderEnvironment, keysSynth } from '~/test-support/freeze-render-harness'
import { convexClient } from '~/lib/convex'
import { cancelCloudMove, CloudMoveBlockedError, runCloudMove, type CloudMoveConvex, type CloudMoveUpload } from './execute'
import { readCloudMoveDone, readCloudMoveState } from './journal'
import { compareCloudMoveSnapshots } from './verify'

const owner = 'owner-1'

const modules = {
  './_generated/api.ts': () => import('../../../convex/_generated/api'),
  './assets.ts': () => import('../../../convex/assets'),
  './automation.ts': () => import('../../../convex/automation'),
  './clips.ts': () => import('../../../convex/clips'),
  './control.ts': () => import('../../../convex/control'),
  './effects.ts': () => import('../../../convex/effects'),
  './projectMixerSettings.ts': () => import('../../../convex/projectMixerSettings'),
  './projects.ts': () => import('../../../convex/projects'),
  './shareInvites.ts': () => import('../../../convex/shareInvites'),
  './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
  './timeline.ts': () => import('../../../convex/timeline'),
  './trackFreezes.ts': () => import('../../../convex/trackFreezes'),
  './tracks.ts': () => import('../../../convex/tracks'),
}

let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>
const report = new Map<string, object>()

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  fakeOpfs = installFakeOpfs()
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/cloud-move-executor/e2e.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

// The local project: the freeze fixture (Aux return, a frozen Keys instrument with a send, reverb, two MIDI clips) plus a group with a
// child, an audio clip, a compressor with a sidechain from Keys, a reverb and master EQ, automation, an arpeggiated lead and a MIDI mapping.
const buildLocalProject = async () => {
  const local = await freezeKeys()
  const { projectId, repository, keys } = local
  const aux = (await repository.loadSnapshot()).tracks.find((track) => track.name === 'Aux')

  if (!aux) throw new Error('The Aux return is missing.')
  const group = await repository.createTrack({ kind: 'audio', name: 'Group', channelRole: 'group' })
  const drums = await repository.createTrack({ kind: 'audio', name: 'Drums', groupId: group.id, volume: 0.6, muted: true })
  const bass = await repository.createTrack({ kind: 'audio', name: 'Bass', soloed: true, color: 'track-3', sends: [{ targetId: aux.id, amount: 0.4, tap: 'pre-fader' }] })
  const lead = await repository.createTrack({ kind: 'instrument', name: 'Lead' })
  const wav = await createFloat32WavFile({ name: 'loop.wav', frames: 48_000 })

  const asset = await createLocalAsset({ projectId, file: wav, metadata: { sourceKind: 'upload', durationSec: 1, sampleRate: 48_000, channelCount: 2 } })

  await repository.createClip({
    trackId: drums.id, startSec: 2, duration: 1, name: 'Loop', sourceAssetId: asset.id, sourceAssetKey: asset.id, sourceKind: 'upload',
    sourceDurationSec: 1, sourceSampleRate: 48_000, sourceChannelCount: 2, gain: 0.8, leftPadSec: 0.1,
  })

  await repository.createClip({ trackId: lead.id, startSec: 4, duration: 2, name: 'Riff', midi: { wave: 'sine', notes: [{ id: 'n1', beat: 0, length: 1, pitch: 64, velocity: 0.9 }] } })

  await setLocalEffect(projectId, lead.id, 'instrument', { kind: 'synth', instanceId: `synth:${lead.id}`, params: keysSynth() })
  await setLocalEffect(projectId, lead.id, 'arp', createDefaultArpeggiatorParams())
  await setLocalEffectInstance(projectId, bass.id, 'compressor', AUDIO_EFFECT_CONTRACTS.compressor.createDefaultParams(), { instanceId: 'bass-comp' })
  await setLocalEffectInstance(projectId, bass.id, 'reverb', createDefaultReverbParams(), { instanceId: 'bass-reverb' })
  await setLocalEffectInstance(projectId, 'master', 'master-eq', AUDIO_EFFECT_CONTRACTS.eq.createDefaultParams(), { instanceId: 'master-eq-1' })
  await repository.setSidechainRoute({ sourceTrackId: keys.id, targetTrackId: bass.id, effectInstanceId: 'bass-comp' })

  const envelope = (target: AutomationEnvelope['target'], parameterId: string, value: number): AutomationEnvelope => ({
    id: automationTargetKey(target, parameterId), projectId, target, targetKey: automationTargetKey(target, parameterId), parameterId, enabled: true,
    points: [{ id: 'p1', timeSec: 0, value, interpolation: 'linear' }, { id: 'p2', timeSec: 4, value: value / 2, interpolation: 'hold' }], updatedAt: 1,
  })

  const wet = getAutomationParameterDescriptor('reverb.wet')
  const volume = getAutomationParameterDescriptor('volume')

  if (!wet || !volume) throw new Error('Automation descriptors are missing.')

  await setLocalAutomationEnvelope(projectId, envelope({ kind: 'track', trackId: bass.id }, 'volume', 0.8))
  await setLocalAutomationEnvelope(projectId, envelope({ kind: 'track', trackId: bass.id, effectInstanceId: 'bass-reverb' }, 'reverb.wet', 0.5))

  const db = await openLocalProjectDb(projectId)
  await db.put('projectState', { key: 'projectMix', value: { masterVolume: 0.7 }, updatedAt: 2 })
  await db.put('projectState', { key: 'loop', value: { enabled: true, startSec: 1, endSec: 5 }, updatedAt: 2 })

  await db.put('projectState', {
    key: LOCAL_MIDI_MAPPINGS_KEY,
    value: [
      { id: 'map-volume', source: { kind: 'cc', controller: 7, channel: 1 }, target: { trackId: bass.id, parameterId: 'volume' }, outputMin: volume.min, outputMax: volume.max },
      { id: 'map-wet', source: { kind: 'cc', controller: 8 }, target: { trackId: bass.id, processorInstanceId: 'bass-reverb', parameterId: 'reverb.wet' }, outputMin: wet.min, outputMax: wet.max },
    ],
    updatedAt: 2,
  })

  await db.put('entities', createLocalProjectEntityRow('locator', 'locator-intro', { id: 'locator-intro', timeSec: 3, name: 'Intro' }, 2))

  return { projectId, asset }
}

let fixture: Awaited<ReturnType<typeof buildLocalProject>>

const localSnapshot = async (projectId: string) => projectSnapshotSchemaV2.parse(
  await createLocalControlService({ actor: { subject: 'local:00000000-0000-4000-8000-000000000000' } }).snapshotV2({ projectId }),
)

const localRows = async (projectId: string) => {
  const rows = await exportLocalProjectRows(projectId)

  return { entities: rows.entities, assets: rows.assets, projectState: rows.projectState }
}

const syncRows = async (projectId: string) => (await exportLocalProjectRows(projectId)).syncState

// A backend, its signed-in owner, and the audio upload port: it writes the sample row the worker's finalize writes, once per key.
const makeWorld = () => {
  const t = convexTest(schema, modules)
  const signedIn = t.withIdentity({ subject: owner })
  // The client's calls go to the signed-in test user.
  const user: CloudMoveConvex = Object.assign(Object.create(convexClient), { mutation: signedIn.mutation.bind(signedIn), query: signedIn.query.bind(signedIn) })
  const uploads: string[] = []

  // Like the upload route: the cloud asset takes its name and type from the file it receives, not from the local asset row.
  const upload: CloudMoveUpload = async ({ projectId, idempotencyKey, asset, file }) => {
    uploads.push(idempotencyKey)
    const assetKey = asset.sourceKind === 'freeze' ? `frz-${idempotencyKey}` : idempotencyKey

    await t.run(async (ctx) => {
      const existing = await ctx.db.query('samples').withIndex('by_room', (q) => q.eq('projectId', projectId)).collect()

      if (existing.some((row) => row.assetKey === assetKey)) return
      await ctx.db.insert('samples', {
        projectId, assetKey, sourceKind: asset.sourceKind === 'freeze' ? 'freeze' : 'upload', name: file.name, mimeType: file.type, sizeBytes: file.size,
        contentSha256: asset.contentHash ?? 'a'.repeat(64), r2Key: `asset-namespaces/test/${assetKey}`, duration: asset.durationSec, sampleRate: asset.sampleRate,
        channelCount: asset.channelCount, ownerUserId: owner, createdAt: 1, updatedAt: 1,
      })
    })

    return { assetKey }
  }

  return { t, user, upload, uploads }
}

type World = ReturnType<typeof makeWorld>

type Fault = { name: string; nth: number; when: 'before' | 'after' }

// Counts calls by function name and, once, fails the nth call to one function: before it ran, or after it committed (a lost response).
const instrument = (base: CloudMoveConvex, fault?: Fault) => {
  const counts = new Map<string, number>()
  let tripped = false

  const guard = async <Result>(ref: Parameters<typeof getFunctionName>[0], run: () => Promise<Result>) => {
    const name = getFunctionName(ref)
    const seen = (counts.get(name) ?? 0) + 1
    counts.set(name, seen)

    if (tripped || fault?.name !== name || fault.nth !== seen) return await run()
    tripped = true

    if (fault.when === 'before') throw new Error('injected failure')
    await run()
    throw new Error('injected lost response')
  }

  const convex: CloudMoveConvex = Object.assign(Object.create(base), {
    mutation: (ref: Parameters<typeof base.mutation>[0], args: Parameters<typeof base.mutation>[1]) => guard(ref, () => base.mutation(ref, args)),
    query: (ref: Parameters<typeof base.query>[0], args: Parameters<typeof base.query>[1]) => guard(ref, () => base.query(ref, args)),
  })

  return { convex, counts, tripped: () => tripped }
}

const tables = ['projects', 'tracks', 'mixerChannels', 'clips', 'effects', 'automationEnvelopes', 'sidechainRoutes', 'samples', 'trackFreezes', 'projectMixerSettings', 'ownerships'] as const

const cloudCounts = (world: World) => world.t.run(async (ctx) => Object.fromEntries(await Promise.all(
  tables.map(async (table) => [table, (await ctx.db.query(table).collect()).length] as const),
)))

let nextCloudId = 0
const cloudId = () => `cloud-move-${nextCloudId += 1}`

const move = (world: World, convex: CloudMoveConvex = world.user) => runCloudMove({
  projectId: fixture.projectId, name: 'Moved', convex, upload: world.upload, createCloudId: () => cloudId(),
})

const cloudSnapshot = async (world: World, projectId: string): Promise<ProjectSnapshotV2> => projectSnapshotSchemaV2.parse(
  await world.user.query(api.control.snapshotV2, { projectId }),
)

const expectEqualSnapshots = async (world: World, moved: Awaited<ReturnType<typeof move>>) => {
  const local = await localSnapshot(fixture.projectId)
  const cloud = await cloudSnapshot(world, moved.cloudProjectId)

  expect(compareCloudMoveSnapshots({ local, cloud, ids: moved.ids })).toEqual([])
  expect(cloud.tracks).toHaveLength(local.tracks.length)
  expect(cloud.clips).toHaveLength(local.clips.length)
  expect(cloud.trackFreezes).toHaveLength(1)
  expect(cloud.midiMappings).toHaveLength(2)
  expect(cloud.locators).toEqual(local.locators)
  expect(cloud.locators).toHaveLength(1)
  expect(cloud.sidechains).toHaveLength(1)
  expect(cloud.automation).toHaveLength(2)
  expect(cloud.assets).toHaveLength(1)
}

// The app deletes through DELETE /api/cloud-projects/:id, which runs these two mutations and then drains R2; convex-test has no worker.
const deleteLikeTheRoute = async (world: World, projectId: string) => {
  await world.user.mutation(api.projects.prepareCloudRoomDeleteAsOwner, { projectId })
  await world.user.mutation(api.projects.finalizeCloudRoomDeleteAsOwner, { projectId })
}

const reset = async () => {
  const rows = await syncRows(fixture.projectId)
  const db = await openLocalProjectDb(fixture.projectId)
  await Promise.all(rows.filter((row) => row.key.startsWith('cloud-move:')).map((row) => db.delete('syncState', row.key)))
}

test('a full move writes every kind of row and the cloud snapshot equals the local one through the id map', async () => {
  fixture = await buildLocalProject()
  const before = await localRows(fixture.projectId)
  const world = makeWorld()
  const moved = await move(world)
  const counts = await cloudCounts(world)

  await expectEqualSnapshots(world, moved)
  expect(await localRows(fixture.projectId)).toEqual(before)
  expect(readCloudMoveState(await syncRows(fixture.projectId))).toBeUndefined()
  expect(readCloudMoveDone(await syncRows(fixture.projectId))?.cloudProjectId).toBe(moved.cloudProjectId)
  expect(world.uploads.length).toBeGreaterThan(1)

  report.set('fullMove', { counts, uploads: world.uploads.length, tracks: moved.ids.tracks.size, clips: moved.ids.clips.size, assets: moved.ids.assets.size, differences: 0 })
}, 600_000)

// Each fault is a place the move can die: before the first write of a phase, or after a write committed and its answer was lost.
const faults: Array<{ label: string; fault: Fault }> = [
  { label: 'after phase 3 (before the first clip)', fault: { name: 'clips:serverCreate', nth: 1, when: 'before' } },
  { label: 'after phase 6 (before the first automation envelope)', fault: { name: 'automation:serverSetEnvelope', nth: 1, when: 'before' } },
  { label: 'inside phase 3 (second track created, answer lost)', fault: { name: 'tracks:serverCreate', nth: 2, when: 'after' } },
  { label: 'inside phase 4 (second clip created, answer lost)', fault: { name: 'clips:serverCreate', nth: 2, when: 'after' } },
  { label: 'inside phase 5 (first chain restored, answer lost)', fault: { name: 'effects:serverRestoreChain', nth: 1, when: 'after' } },
  { label: 'inside phase 8 (first MIDI mapping committed, answer lost)', fault: { name: 'control:commitV1', nth: 1, when: 'after' } },
  { label: 'inside phase 9 (freeze begun, answer lost)', fault: { name: 'trackFreezes:begin', nth: 1, when: 'after' } },
  { label: 'inside phase 9 (freeze committed, answer lost)', fault: { name: 'trackFreezes:commit', nth: 1, when: 'after' } },
]

test('after a failure, a resume continues from the journal without duplicate rows and ends equal', async () => {
  await reset()
  const clean = makeWorld()
  const counting = instrument(clean.user)
  await move(clean, counting.convex)
  const baseline = await cloudCounts(clean)
  const lastSnapshotRead = counting.counts.get('control:snapshotV2') ?? 0
  const results = new Map<string, object>()

  const cases = [...faults, { label: 'after phase 9 (before the verify read)', fault: { name: 'control:snapshotV2', nth: lastSnapshotRead, when: 'before' as const } }]

  for (const { label, fault } of cases) {
    await reset()
    const world = makeWorld()
    const faulty = instrument(world.user, fault)

    await expect(move(world, faulty.convex)).rejects.toThrow(/injected/)
    expect(faulty.tripped()).toBe(true)

    const interrupted = readCloudMoveState(await syncRows(fixture.projectId))
    expect(interrupted?.cloudProjectId).toBeDefined()

    const resumed = await move(world)
    expect(resumed.cloudProjectId).toBe(interrupted?.cloudProjectId ?? '')
    expect(await cloudCounts(world)).toEqual(baseline)
    await expectEqualSnapshots(world, resumed)
    results.set(label, { interruptedAtPhase: interrupted?.phase, rows: await cloudCounts(world) })
  }

  report.set('resume', Object.fromEntries(results))
}, 900_000)

test('cancel deletes the half-built cloud project and clears the journal; the local project is untouched', async () => {
  await reset()
  const before = await localRows(fixture.projectId)
  const world = makeWorld()
  const faulty = instrument(world.user, { name: 'clips:serverCreate', nth: 2, when: 'before' })

  await expect(move(world, faulty.convex)).rejects.toThrow(/injected/)
  const state = readCloudMoveState(await syncRows(fixture.projectId))
  expect((await cloudCounts(world)).tracks).toBeGreaterThan(0)

  const deleted: string[] = []
  await cancelCloudMove({ projectId: fixture.projectId, deleteCloudProject: async (id) => { deleted.push(id); await deleteLikeTheRoute(world, id) } })
  expect(deleted).toEqual([state?.cloudProjectId ?? ''])

  const counts = await cloudCounts(world)
  expect(counts.projects).toBe(0)
  expect(counts.tracks).toBe(0)
  expect(counts.clips).toBe(0)
  expect((await syncRows(fixture.projectId)).filter((row) => row.key.startsWith('cloud-move:'))).toEqual([])
  expect(await localRows(fixture.projectId)).toEqual(before)

  // A new move starts from nothing: another cloud project, not the cancelled one.
  const again = await move(world)
  expect(again.cloudProjectId).not.toBe(state?.cloudProjectId)
  await expectEqualSnapshots(world, again)
  report.set('cancel', { cancelledProject: state?.cloudProjectId, afterCancel: counts })
}, 600_000)

// A backup keeps its own asset mapping: the move's mapping must not replace it, resume must not lose it and cancel must not delete it.
test('the move leaves the backup asset mapping rows byte-identical through a full move, a resume and a cancel', async () => {
  await reset()
  const db = await openLocalProjectDb(fixture.projectId)
  await Promise.all(assetCloudIdMappingRows([{ localId: fixture.asset.id, cloudId: 'backup-project-asset-key' }]).map((row) => db.put('syncState', row)))
  const backupRows = async () => JSON.stringify((await syncRows(fixture.projectId)).filter((row) => row.key.startsWith('cloud-id:') || row.key.startsWith('local-id:')))
  const seeded = await backupRows()

  expect(JSON.parse(seeded).length).toBeGreaterThan(0)

  const world = makeWorld()
  const faulty = instrument(world.user, { name: 'clips:serverCreate', nth: 2, when: 'before' })

  await expect(move(world, faulty.convex)).rejects.toThrow(/injected/)
  expect(await backupRows()).toBe(seeded)

  const resumed = await move(world)

  expect(await backupRows()).toBe(seeded)
  expect(resumed.ids.assets.get(fixture.asset.id)).not.toBe('backup-project-asset-key')

  await reset()
  const cancelled = makeWorld()
  await expect(move(cancelled, instrument(cancelled.user, { name: 'clips:serverCreate', nth: 2, when: 'before' }).convex)).rejects.toThrow(/injected/)
  await cancelCloudMove({ projectId: fixture.projectId, deleteCloudProject: (id) => deleteLikeTheRoute(cancelled, id) })

  expect(await backupRows()).toBe(seeded)
})

// The cloud project stays hidden and unshareable until phase 10 verifies it: importPendingAt is set by the create and cleared last.
test('the cloud project is marked as importing from its creation until the verify passes', async () => {
  await reset()
  const world = makeWorld()
  const importing = (projectId: string) => world.t.run(async (ctx) => (await ctx.db.query('projects').collect()).some((row) => row.projectId === projectId && row.importPendingAt !== undefined))
  const faulty = instrument(world.user, { name: 'clips:serverCreate', nth: 2, when: 'before' })

  await expect(move(world, faulty.convex)).rejects.toThrow(/injected/)
  const interrupted = readCloudMoveState(await syncRows(fixture.projectId))

  expect(await importing(interrupted?.cloudProjectId ?? '')).toBe(true)
  expect(await world.user.query(api.projects.listMineDetailed, {})).toEqual([])

  const moved = await move(world)

  expect(await importing(moved.cloudProjectId)).toBe(false)
  expect((await world.user.query(api.projects.listMineDetailed, {})).map((project) => project.projectId)).toEqual([moved.cloudProjectId])
  await expect(world.user.mutation(api.shareInvites.create, { projectId: moved.cloudProjectId, role: 'viewer' })).resolves.toMatchObject({ token: expect.any(String) })
}, 600_000)

test('a clip whose audio file is missing blocks the move before anything is written to the cloud', async () => {
  const project = await createLocalProject('Missing audio')
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ kind: 'audio', name: 'Vocals' })
  await repository.createClip({ trackId: track.id, startSec: 0, duration: 1, name: 'Take 1', sourceAssetId: 'asset:ghost', sourceAssetKey: 'asset:ghost', sourceKind: 'upload' })
  const world = makeWorld()

  const failure = await runCloudMove({ projectId: project.id, name: 'Moved', convex: world.user, upload: world.upload, createCloudId: () => cloudId() }).catch((error) => error)

  expect(failure).toBeInstanceOf(CloudMoveBlockedError)
  expect(failure instanceof CloudMoveBlockedError && failure.blockers).toEqual([
    { reason: 'missing-audio', clipId: expect.any(String), clipName: 'Take 1', trackId: track.id, trackName: 'Vocals' },
  ])
  expect((await cloudCounts(world)).projects).toBe(0)
  expect((await syncRows(project.id)).filter((row) => row.key.startsWith('cloud-move:'))).toEqual([])
})
