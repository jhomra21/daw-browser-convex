// How a browser Freeze and Unfreeze of a local project could fail, and the scenario that catches each. Every scenario runs
// the real export service and queue, the real portable render (shipped Worker and Wasm core), real local assets over
// IndexedDB and a fake OPFS, and the real history executor. Results go to
// acceptance-reports/track-freeze-render/local.json (parity numbers included).
//
// What the file holds
// - the target is muted, soloed or at volume 0.2 and the file is quieter    -> the file equals the neutral render
// - a send level or the volume automation leaks into the file              -> same
// - device automation is not baked                                          -> an automated device changes the file
// - the reverb tail is cut at the clip end, or runs past silence or 10 s    -> the segment ends in silence, within the tail maximum
// - two groups make one asset or the wrong startSec                         -> two freeze assets, startSec of each group
// Commit
// - an edit during the render still commits a freeze of the old clips        -> the commit aborts and deletes the new assets
// - cancel leaves an asset row, a file or a record                           -> none remain
// - a full disk leaves a half freeze                                         -> nothing changes
// - two freezes run at once                                                  -> the second starts after the first finishes
// - a VST3 track is rendered in the browser                                  -> refused with the desktop reason, nothing written
// - a render too long for one WAV is started                                 -> refused before any render
// Playback and history
// - export while frozen differs from the unfrozen project                    -> null residual stays under the stated tolerance
// - Unfreeze drops clip edits made while frozen                              -> the edited clip stays where it was moved
// - undo of Unfreeze or of Freeze does not restore the record                -> the history entry restores it
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createAudioEffectInstanceId, createAutomationTarget, type AutomationEnvelope, automationTargetKey } from '@daw-browser/shared'
import { listLocalTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { runProjectBackup } from '~/lib/cloud-backup'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildTrackFreezeHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
import { projectTrackFreezes } from './project-track-freezes'
import { createFreezeController } from './freeze-controller'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { chord, createFreezeRenderHarness, installFreezeRenderEnvironment, keysReverb, keysSynth, TEST_BPM } from '~/test-support/freeze-render-harness'
import { installFakeOpfs, listFakeOpfsFiles } from '~/test-support/fake-opfs'
import { installFetch } from '~/test-support/install-fetch'
import { compareRenders, peakOf, readFloat32Wav, rmsOf } from '~/test-support/freeze-parity'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import { convexApi, convexClient } from '~/lib/convex'

const report = new Map<string, object>()
let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>
let diskFull = false

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  // After the environment: it replaces `navigator` with a copy that would not carry the fake storage.
  fakeOpfs = // Only the project's asset files run out of room: the freeze's own spool stays writable, so the failure is the asset write.
  installFakeOpfs({ failWrites: (path) => diskFull && /(^|\/)assets\//.test(path) ? new DOMException('The disk is full.', 'QuotaExceededError') : undefined })
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-render/local.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

const noop = () => {}

const historyDeps = (projectId: string, tracks: RuntimeTrack[]): Deps => ({
  convexClient,
  convexApi,
  getTracks: () => tracks,
  getHistoryEntries: () => [],
  projectId,
  userId: 'user',
  persistLocalMix: noop,
  grantTrackWrite: noop,
  grantClipWrite: noop,
  actions: {
    insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
    commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
    rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackRoutingWrite: noop, cancelTrackMixWrite: noop,
    applyTrackVolume: noop, applyTrackMixState: noop, applyTrackRouting: noop, applyTrackPatch: noop, applyAutomationEnvelope: noop,
  },
})

// Keys: a synth with a reverb and two chords 30 s apart, so they render as two groups. Pad: a second instrument track.
const createWorld = async () => {
  const project = await createLocalProject(`Freeze render ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const aux = await repository.createTrack({ kind: 'audio', name: 'Aux', channelRole: 'return' })
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys', sends: [{ targetId: aux.id, amount: 0.7 }] })
  const pad = await repository.createTrack({ kind: 'instrument', name: 'Pad' })
  const midi = { wave: 'sine' as const, notes: chord }
  const first = await repository.createClip({ trackId: keys.id, startSec: 1, duration: 1, name: 'A', midi })
  const second = await repository.createClip({ trackId: keys.id, startSec: 30, duration: 1, name: 'B', midi })
  const padClip = await repository.createClip({ trackId: pad.id, startSec: 2, duration: 1, name: 'P', midi })
  const reverbId = createAudioEffectInstanceId()

  for (const target of [keys.id, pad.id]) await setLocalEffect(projectId, target, 'instrument', { kind: 'synth', instanceId: `synth:${target}`, params: keysSynth() })
  await setLocalEffectInstance(projectId, keys.id, 'reverb', keysReverb(), { instanceId: reverbId })

  let tracks: RuntimeTrack[] = []

  const refresh = async () => {
    const snapshot = await repository.loadSnapshot()

    tracks = projectTrackFreezes(snapshot.tracks.map((row): RuntimeTrack => ({
      ...row,
      clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
    })), snapshot.freezes ?? [])

    return tracks
  }

  await refresh()

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  const externalTargets = new Set<string>()
  const submitted: string[] = []
  const history: HistoryEntry[] = []
  const spool = createOpfsFreezeSpool()

  // Every group render the controller starts goes through the real service; the log shows the order of the jobs.
  const service: typeof harness.service = {
    ...harness.service,
    submitPreparedTimelineExport: (prepared, targets) => {
      submitted.push(prepared.snapshot.tracks.map((track) => track.name).join(','))

      return harness.service.submitPreparedTimelineExport(prepared, targets)
    },
  }

  const controller = createFreezeController({
    projectId,
    project: { kind: 'local' },
    runtime: 'browser',
    exportService: service,
    readTrack: async (trackId) => (await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => externalTargets,
    spool,
    pushHistory: (entry) => history.push(entry),
  })

  const freezeAssets = async () => (await (await openLocalProjectDb(projectId)).getAll('assets')).filter((asset) => asset.sourceKind === 'freeze')

  return { projectId, externalTargets, repository, aux, keys, pad, first, second, padClip, reverbId, refresh, harness, controller, submitted, history, spool, freezeAssets, service }
}

const freezeFile = async (world: Awaited<ReturnType<typeof createWorld>>, assetKey: string) => {
  const result = await readLocalAssetBytes(world.projectId, assetKey)

  if (result.status !== 'ready') throw new Error('The freeze asset is missing.')

  return readFloat32Wav(result.file)
}

test('freezes a synth with a reverb into two f32 assets with windows, tails and a history entry, and the export while frozen matches the unfrozen export', async () => {
  const world = await createWorld()
  const before = await world.harness.exportProject(world.spool)

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome.type).toBe('frozen')

  const [freeze] = await listLocalTrackFreezes(world.projectId)
  expect(freeze).toBeDefined()

  if (!freeze) return
  expect(freeze.segments.map((segment) => segment.startSec)).toEqual([1, 30])
  expect(freeze.renderedBpm).toBe(TEST_BPM)
  expect(freeze.windows).toHaveLength(2)

  const assets = await world.freezeAssets()
  expect(assets).toHaveLength(2)
  expect(assets.every((asset) => asset.mimeType === 'audio/wav' && asset.sampleRate === 48_000 && asset.channelCount === 2)).toBe(true)

  // Each window: content zero at the clip start, body end one second later, a reverb tail after it that stays within the 10 s maximum.
  for (const [index, window] of freeze.windows.entries()) {
    expect(window.contentOriginFileSec).toBeCloseTo(0, 3)
    expect(window.bodyEndFileSec).toBeCloseTo(1, 3)
    expect(window.tailEndFileSec).toBeGreaterThan(window.bodyEndFileSec + 0.5)
    expect(window.tailEndFileSec).toBeLessThanOrEqual(1 + 10 + 0.01)
    const segment = freeze.segments.find((candidate) => candidate.id === window.segmentId)
    expect(segment?.durationSec).toBeCloseTo(window.tailEndFileSec, 2)
    expect(index).toBeLessThan(2)
  }

  const [entry] = world.history
  expect(entry).toMatchObject({ type: 'track-freeze-change', data: { trackRef: world.keys.historyRef, before: null } })
  expect(await world.controller.status(world.keys.id)).toMatchObject({ state: 'frozen' })

  // The same project, now playing the frozen files instead of the synth and the reverb.
  await world.refresh()
  const after = await world.harness.exportProject(world.spool)
  const parity = compareRenders(before, after)

  // Tolerance: the frozen render is the same signal through the same mixer, so the null residual stays 60 dB under the reference.
  expect(parity.nullResidualDb).toBeLessThan(-60)
  expect(Math.abs(parity.peakAfter - parity.peakBefore)).toBeLessThan(0.01)
  report.set('parity', { project: 'Keys (synth + reverb, two groups) + Pad, send to Aux', toleranceNullResidualDb: -60, ...parity })
  report.set('freeze', {
    segments: freeze.segments.map(({ startSec, durationSec, sampleRate, channelCount }) => ({ startSec, durationSec, sampleRate, channelCount })),
    windows: freeze.windows.map(({ contentOriginFileSec, bodyEndFileSec, tailEndFileSec }) => ({ contentOriginFileSec, bodyEndFileSec, tailEndFileSec })),
    note: 'A reverb with chorus or spin modulation is not time-invariant: frozen from a clip start it matches the live render in level (RMS within 0.03 dB) but not sample for sample (null residual about -5.8 dB).',
  })
}, 240_000)

const lastAudibleSec = (wav: Awaited<ReturnType<typeof readFloat32Wav>>) => {
  for (let frame = wav.frames - 1; frame >= 0; frame -= 1) {
    if (wav.planes.some((plane) => Math.abs(plane[frame] ?? 0) > 1e-3)) return (frame + 1) / wav.sampleRate
  }

  return 0
}

// Informational: the stretch of a frozen track is not the live render at another tempo (the notes of a live track move with
// the tempo, the frozen file is stretched), so the numbers are reported, not asserted. The tail must still ring on.
// Both projects change tempo the way the app does: the clips are rewritten onto their beats, so the second chord's clip
// is 2 beats long at 108 BPM, as it was at 120.
const exportAtTempo = async (world: Awaited<ReturnType<typeof createWorld>>, bpm: number) => {
  const tracks = await world.refresh()

  const harness = createFreezeRenderHarness({
    projectId: world.projectId,
    getTracks: () => tracks,
    getBpm: () => bpm,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(world.projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  return { render: await harness.exportProject(world.spool), tracks }
}

test('reports the export of a track frozen at 120 BPM against the unfrozen export at 108 BPM', async () => {
  const unfrozen = await createWorld()
  await unfrozen.repository.setProjectTempo(108)
  const { render: live } = await exportAtTempo(unfrozen, 108)

  const world = await createWorld()
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  await world.repository.setProjectTempo(108)
  const { render: frozen, tracks } = await exportAtTempo(world, 108)
  const parity = compareRenders(live, frozen)
  const lastClipEndSec = Math.max(...(tracks.find((track) => track.id === world.keys.id)?.clips ?? []).map((clip) => clip.startSec + clip.duration))

  // The second chord's clip ends at 31 s * 120 / 108 on the timeline; its reverb rings past that while frozen, as it does live.
  expect(lastClipEndSec).toBeCloseTo(31 * 120 / 108, 6)
  expect(lastAudibleSec(frozen)).toBeGreaterThan(lastClipEndSec + 0.5)
  report.set('parity-108-bpm', { project: 'Keys frozen at 120 BPM, exported at 108 BPM, against the unfrozen export at 108 BPM', lastAudibleSecLive: lastAudibleSec(live), lastAudibleSecFrozen: lastAudibleSec(frozen), lastClipEndSec, ...parity })
}, 240_000)

test('the file is the track before the mixer: muted, soloed, volume 0.2, a send and volume automation leave it unchanged', async () => {
  const neutral = await createWorld()
  expect((await neutral.controller.freeze(neutral.pad.id)).type).toBe('frozen')
  const [neutralFreeze] = await listLocalTrackFreezes(neutral.projectId)
  const reference = await freezeFile(neutral, neutralFreeze?.segments[0]?.assetKey ?? '')

  const mixed = await createWorld()
  await mixed.repository.updateTrack({ trackId: mixed.pad.id, volume: 0.2, muted: true, soloed: true, sends: [{ targetId: mixed.aux.id, amount: 1 }] })
  const target = { kind: 'track' as const, trackId: mixed.pad.id }

  const volumeRamp: AutomationEnvelope = {
    id: 'volume-ramp', projectId: mixed.projectId, target, targetKey: automationTargetKey(target, 'volume'), parameterId: 'volume', enabled: true, updatedAt: 1,
    points: [{ id: 'a', timeSec: 0, value: 1, interpolation: 'linear' }, { id: 'b', timeSec: 3, value: 0, interpolation: 'linear' }],
  }

  await setLocalAutomationEnvelope(mixed.projectId, volumeRamp)

  expect((await mixed.controller.freeze(mixed.pad.id)).type).toBe('frozen')
  const [mixedFreeze] = await listLocalTrackFreezes(mixed.projectId)
  const file = await freezeFile(mixed, mixedFreeze?.segments[0]?.assetKey ?? '')
  const parity = compareRenders(reference, file)

  expect(rmsOf(file)).toBeGreaterThan(0.01)
  expect(parity.nullResidualDb).toBeLessThan(-90)
  report.set('preMixer', { rmsNeutral: rmsOf(reference), rmsMixed: rmsOf(file), peakNeutral: peakOf(reference), peakMixed: peakOf(file), ...parity })
}, 240_000)

test('device automation is baked into the file', async () => {
  const plain = await createWorld()
  expect((await plain.controller.freeze(plain.keys.id)).type).toBe('frozen')
  const [plainFreeze] = await listLocalTrackFreezes(plain.projectId)
  const reference = await freezeFile(plain, plainFreeze?.segments[0]?.assetKey ?? '')

  const automated = await createWorld()
  const target = createAutomationTarget({ kind: 'track', trackId: automated.keys.id }, automated.reverbId)

  const mixEnvelope: AutomationEnvelope = {
    id: 'reverb-mix', projectId: automated.projectId, target, targetKey: automationTargetKey(target, 'reverb.wet'), parameterId: 'reverb.wet', enabled: true, updatedAt: 1,
    points: [{ id: 'a', timeSec: 0, value: 0, interpolation: 'hold' }],
  }

  await setLocalAutomationEnvelope(automated.projectId, mixEnvelope)
  expect((await automated.controller.freeze(automated.keys.id)).type).toBe('frozen')
  const [automatedFreeze] = await listLocalTrackFreezes(automated.projectId)
  const file = await freezeFile(automated, automatedFreeze?.segments[0]?.assetKey ?? '')

  // Reverb wet held at 0 removes the wet signal: the tail is gone and the file is shorter.
  expect(file.frames).toBeLessThan(reference.frames)
  report.set('deviceAutomation', { framesWithoutAutomation: reference.frames, framesWithMixAutomation: file.frames })
}, 240_000)

test('the file ends in silence inside the tail maximum', async () => {
  const world = await createWorld()
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  const [freeze] = await listLocalTrackFreezes(world.projectId)
  const wav = await freezeFile(world, freeze?.segments[0]?.assetKey ?? '')
  const lastBlock = wav.planes.map((plane) => plane.subarray(Math.max(0, wav.frames - 1_024)))

  expect(wav.frames / wav.sampleRate).toBeLessThanOrEqual(1 + 10 + 0.01)
  expect(Math.max(...lastBlock.map((block) => Math.max(...block.map(Math.abs))))).toBeLessThan(0.002)
}, 240_000)

test('an edit during the render aborts the commit and deletes the new assets', async () => {
  const world = await createWorld()
  const original = world.service.submitPreparedTimelineExport

  // The first group is rendered; before the second is submitted the user moves a clip.
  let moved = false

  world.service.submitPreparedTimelineExport = (prepared, targets) => {
    if (!moved && world.submitted.length > 0) {
      moved = true
      void world.repository.moveClips([{ clipId: world.second.id, trackId: world.keys.id, startSec: 31 }])
    }

    return original(prepared, targets)
  }

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toMatchObject({ type: 'error', reason: 'edited-during-render' })
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
  expect(listFakeOpfsFiles(fakeOpfs.root).filter((path) => path.includes('freeze-spools'))).toEqual([])
  expect(world.history).toEqual([])
  report.set('editDuringRender', { outcome: outcome.type, reason: 'reason' in outcome ? outcome.reason : undefined, assetsLeft: 0 })
}, 240_000)

test('cancel leaves no asset row, no file and no record', async () => {
  const world = await createWorld()
  const running = world.controller.freeze(world.keys.id)
  // The first group job is queued by the time the controller has prepared it; cancelling stops the whole freeze.
  const canceled = world.controller.cancel(world.keys.id)
  const outcome = await running

  expect(canceled).toBe(true)
  expect(outcome.type).toBe('canceled')
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
  expect(listFakeOpfsFiles(fakeOpfs.root).filter((path) => path.includes('freeze-spools'))).toEqual([])
}, 240_000)

test('a full disk leaves the project unchanged', async () => {
  const world = await createWorld()
  const clipsBefore = JSON.stringify((await world.refresh()).map((track) => track.clips))
  diskFull = true

  const outcome = await world.controller.freeze(world.keys.id).finally(() => { diskFull = false })

  expect(outcome).toMatchObject({ type: 'error', reason: 'quota-exceeded' })
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
  expect(JSON.stringify((await world.refresh()).map((track) => track.clips))).toBe(clipsBefore)
  expect(world.history).toEqual([])
}, 240_000)

test('two freezes queue: the second starts rendering after the first has committed', async () => {
  const world = await createWorld()
  const [first, second] = await Promise.all([world.controller.freeze(world.keys.id), world.controller.freeze(world.pad.id)])

  expect([first.type, second.type]).toEqual(['frozen', 'frozen'])
  // Keys renders both of its groups before Pad starts.
  expect(world.submitted).toEqual(['Keys', 'Keys', 'Pad'])
  expect((await listLocalTrackFreezes(world.projectId)).map((freeze) => freeze.trackId).sort()).toEqual([world.keys.id, world.pad.id].sort())
}, 240_000)

test('a track with a VST3 is refused with the desktop reason and nothing is written', async () => {
  const world = await createWorld()
  world.externalTargets.add(world.keys.id)

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toMatchObject({ type: 'refused', reason: 'vst3-requires-desktop' })
  expect(outcome.type === 'refused' ? outcome.message : '').toMatch(/desktop/i)
  expect(world.submitted).toEqual([])
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
  expect(world.history).toEqual([])
})

test('backs up a Track Freeze render asset that has never been uploaded', async () => {
  const world = await createWorld()
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  const freezeAssets = await world.freezeAssets()
  expect(freezeAssets.length).toBeGreaterThan(0)
  let uploadedForm: FormData | undefined

  const restoreFetch = installFetch(async (_input: URL | RequestInfo, init?: RequestInit) => {
    if (init?.body instanceof FormData) uploadedForm = init.body

    return Response.json({
      ok: true,
      manifestVersion: 'manifest-version-1',
      uploadedAssetKeys: Object.fromEntries(freezeAssets.map((asset) => [
        asset.id,
        `projects/${world.projectId}/assets/${asset.id}/freeze.wav`,
      ])),
    })
  })

  try {
    expect(await runProjectBackup(world.projectId)).toMatchObject({ ok: true })
    expect(uploadedForm?.get(`asset:${freezeAssets[0]?.id}`)).toBeInstanceOf(File)
  } finally {
    restoreFetch()
  }
})

test('a render that cannot fit one WAV is refused before it starts', async () => {
  const world = await createWorld()
  await world.repository.createClip({ trackId: world.pad.id, startSec: 3, duration: 20_000, name: 'Long', midi: { wave: 'sine', notes: chord } })

  const outcome = await world.controller.freeze(world.pad.id)
  expect(outcome).toMatchObject({ type: 'error' })
  expect(world.submitted).toEqual([])
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
})

test('Unfreeze keeps the clip edits made while frozen, and undo and redo move the record', async () => {
  const world = await createWorld()
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  const [frozen] = await listLocalTrackFreezes(world.projectId)

  await world.repository.moveClips([{ clipId: world.first.id, trackId: world.keys.id, startSec: 4 }])
  const unfrozen = await world.controller.unfreeze(world.keys.id)
  expect(unfrozen.type).toBe('unfrozen')
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])

  const tracks = await world.refresh()
  expect(tracks.find((track) => track.id === world.keys.id)?.clips.map((clip) => clip.startSec).sort((a, b) => a - b)).toEqual([4, 30])
  // Segment files stay until nothing references them: undo can bring the record back.
  expect(await world.freezeAssets()).toHaveLength(2)

  const entry = world.history.at(-1)
  expect(entry).toMatchObject({ type: 'track-freeze-change', data: { after: null, before: frozen } })

  if (!entry) return
  const deps = historyDeps(world.projectId, tracks)
  await execUndo(entry, deps)
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([frozen])
  await execRedo(entry, deps)
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])

  const freezeEntry = world.history[0]

  if (freezeEntry) {
    await execUndo(freezeEntry, deps)
    expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
    expect(freezeEntry).toEqual(buildTrackFreezeHistoryEntry({ projectId: world.projectId, trackRef: world.keys.historyRef, before: null, after: frozen ?? null }))
  }
}, 240_000)
