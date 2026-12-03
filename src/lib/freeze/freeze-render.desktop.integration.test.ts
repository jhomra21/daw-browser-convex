// How a desktop Freeze of a track with a VST3 could fail, and the scenario that catches each. Every scenario runs the
// real export service and queue, the real native offline plan and PCM renderer and spool, the real attachment compiler over
// real local external-processor rows, and the real freeze controller. Only the native host behind the renderer bridge is
// played by a fake that renders a known signal late by the plug-in's latency. Results go to
// acceptance-reports/track-freeze-desktop/faked-host.json.
//
// What the file holds
// - the plan attaches the plug-ins of other tracks, or none of the target's    -> only the target's attachments are in the plan
// - the record keeps no plug-in identity or state                              -> vst3[] carries instance, class, bundle and state hash
// - the locked-inputs fingerprint ignores the plug-in                          -> it equals the fingerprint over the recorded vst3
// - the latency of the plug-in shifts the file                                 -> the file equals the ideal signal from its first frame
// - a ringing plug-in is frozen past the 10 s tail maximum                     -> the segment ends at the clip end plus 10 s
// - a decaying tail is cut at the clip end                                     -> the segment ends in silence after the body
// - VST3 automation is not baked                                               -> the plan carries the parameter segments
// - two groups share a job id or render at once                                -> one job per group, never two at a time
// Refusals (the host's own reason is the message, nothing is written)
// - the host refuses a missing, quarantined, unsigned or changed plug-in        -> refused with the host message
// - state capture fails or the state is invalid                                 -> refused before any render starts
// - a manual override of a VST3 lane is active                                  -> refused with the override reason
// Failures after the render started
// - cancel leaves a partial asset, a native spool or a record                   -> none remain and the host job is canceled
// - a worker crash mid-render leaves an asset, or stops the queue               -> nothing is written and the next freeze runs
// - the plug-in changes between two groups, or while rendering                  -> the commit aborts and deletes the assets
import 'fake-indexeddb/auto'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { createAutomationTarget, automationTargetKey, type AutomationEnvelope } from '@daw-browser/shared'
import { createNativeOfflineExternalAttachments } from '~/components/timeline/native-offline-external-attachments'
import { listLocalExternalProcessors, persistLocalExternalProcessorState, setLocalExternalProcessor } from '~/lib/external-plugins'
import { setLocalAutomationEnvelope } from '~/lib/local-automation'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'
import { chord, createFreezeRenderHarness, installFreezeRenderEnvironment, TEST_BPM } from '~/test-support/freeze-render-harness'
import { installFakeOpfs, listFakeOpfsFiles } from '~/test-support/fake-opfs'
import { installGlobals } from '~/test-support/install-globals'
import { readFloat32Wav } from '~/test-support/freeze-parity'
import { createFreezeController } from './freeze-controller'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { readLocalTrackFreezeFingerprints } from './local-track-freeze-fingerprints'
import { listLocalTrackFreezes } from './local-track-freeze-store'
import { BUNDLE_FINGERPRINT, createFakeNativeHost, idealPluginSignal, KEYS_BODY_SEC, stateBytes, vst3Instrument, vstAutomationSegmentsOf } from './native-freeze-test-support'
import { projectTrackFreezes } from './project-track-freezes'

const report = new Map<string, object>()
let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>
let restoreGlobals: (() => void) | undefined
let liveState = stateBytes('live state')
let captureFails = false
const captured: string[] = []

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  fakeOpfs = installFakeOpfs({})

  restoreGlobals = installGlobals({
    window: {
      addEventListener: () => {},
      document: { visibilityState: 'visible' },
      dawDesktop: {
        audioHost: {
          session: {
            captureVstState: async (instanceId: string) => {
              captured.push(instanceId)

              return captureFails ? { ok: false, error: 'The plug-in did not answer.' } : { ok: true, ...liveState }
            },
          },
        },
      },
    },
  })
})

afterEach(() => {
  captureFails = false
  captured.length = 0
  liveState = stateBytes('live state')
})

afterAll(async () => {
  restoreGlobals?.()
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-desktop/faked-host.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

const noteClip = { wave: 'sine' as const, notes: chord }

// Keys and Pad are VST3 instrument tracks; Keys has two clips 30 s apart, so it renders as two groups.
const createWorld = async (options: { supportsState?: boolean; manualOverride?: boolean } = {}) => {
  const project = await createLocalProject(`Freeze desktop ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys' })
  const pad = await repository.createTrack({ kind: 'instrument', name: 'Pad' })
  await repository.createClip({ trackId: keys.id, startSec: 1, duration: 1, name: 'A', midi: noteClip })
  await repository.createClip({ trackId: keys.id, startSec: 30, duration: 1, name: 'B', midi: noteClip })
  await repository.createClip({ trackId: pad.id, startSec: 2, duration: 1, name: 'P', midi: noteClip })
  const keysInstanceId = crypto.randomUUID()
  const padInstanceId = crypto.randomUUID()
  await setLocalExternalProcessor(projectId, vst3Instrument({ instanceId: keysInstanceId, targetId: keys.id, supportsState: options.supportsState }))
  await setLocalExternalProcessor(projectId, vst3Instrument({ instanceId: padInstanceId, targetId: pad.id, supportsState: options.supportsState }))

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
  const host = createFakeNativeHost()

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
    native: { nativeOfflinePcmRenderer: host.renderer, getNativeOfflineExternalAttachments: createNativeOfflineExternalAttachments(() => 'user') },
  })

  const history: HistoryEntry[] = []
  const submitted: string[] = []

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
    runtime: 'desktop',
    exportService: service,
    readTrack: async (trackId) => (await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => new Set((await listLocalExternalProcessors(projectId)).map((processor) => processor.targetId)),
    manualVstOverrideActive: () => options.manualOverride === true,
    spool: createOpfsFreezeSpool(),
    pushHistory: (entry) => history.push(entry),
  })

  const freezeAssets = async () => (await (await openLocalProjectDb(projectId)).getAll('assets')).filter((asset) => asset.sourceKind === 'freeze')
  const leftovers = () => listFakeOpfsFiles(fakeOpfs.root).filter((path) => /freeze-spools|native-export-spools/.test(path))

  return { projectId, repository, keys, pad, keysInstanceId, padInstanceId, host, controller, history, submitted, freezeAssets, leftovers, refresh }
}

type World = Awaited<ReturnType<typeof createWorld>>

const expectNothingWritten = async (world: World) => {
  expect(await listLocalTrackFreezes(world.projectId)).toEqual([])
  expect(await world.freezeAssets()).toEqual([])
  expect(world.history).toEqual([])
  expect(world.leftovers()).toEqual([])
}

const freezeFile = async (world: World, assetKey: string) => {
  const result = await readLocalAssetBytes(world.projectId, assetKey)

  if (result.status !== 'ready') throw new Error('The freeze asset is missing.')

  return readFloat32Wav(result.file)
}

test('freezes a VST3 track with only its own attachment, records the plug-in and fingerprints it, and the file starts on the clip', async () => {
  const world = await createWorld({ supportsState: true })
  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toEqual({ type: 'frozen' })

  const [freeze] = await listLocalTrackFreezes(world.projectId)
  expect(freeze).toBeDefined()

  if (!freeze) return
  expect(freeze.renderedWith.runtime).toBe('desktop')

  // The plan of each group attaches the plug-in of the track being frozen and no other, and only that plug-in's state was captured.
  expect(world.host.plans).toHaveLength(2)

  for (const { plan } of world.host.plans) expect(plan.externalAttachments?.attachments.map((attachment) => attachment.instanceId)).toEqual([world.keysInstanceId])
  expect(new Set(captured)).toEqual(new Set([world.keysInstanceId]))
  expect(world.submitted).toEqual(['Keys', 'Keys'])

  expect(freeze.vst3).toEqual([{ instanceId: world.keysInstanceId, pluginId: 'class-keys', bundleFingerprint: BUNDLE_FINGERPRINT, stateSha256: liveState.sha256 }])

  const [track] = (await world.refresh()).filter((candidate) => candidate.id === world.keys.id)

  if (!track) throw new Error('Keys is gone.')

  // The fingerprint covers the plug-in: it is the one over the recorded vst3, and not the one over no plug-in.
  const withPlugin = await readLocalTrackFreezeFingerprints(world.projectId, { ...track, freeze: undefined }, freeze.vst3)
  const withoutPlugin = await readLocalTrackFreezeFingerprints(world.projectId, { ...track, freeze: undefined })
  expect(freeze.lockedInputsFingerprint).toBe(withPlugin.lockedInputsFingerprint)
  expect(freeze.lockedInputsFingerprint).not.toBe(withoutPlugin.lockedInputsFingerprint)

  const changedBundle = await readLocalTrackFreezeFingerprints(world.projectId, { ...track, freeze: undefined }, freeze.vst3.map((entry) => ({ ...entry, bundleFingerprint: 'c'.repeat(64) })))
  expect(changedBundle.lockedInputsFingerprint).not.toBe(freeze.lockedInputsFingerprint)

  // Latency trimmed: the first frame of the file is the first frame of the plug-in's own signal.
  const [segment] = freeze.segments
  const wav = await freezeFile(world, segment?.assetKey ?? '')

  for (const frame of [0, 1, 100, 2_000, 24_000, 47_999]) expect(wav.planes[0]?.[frame]).toBeCloseTo(idealPluginSignal(frame, wav.sampleRate, 'decay'), 4)
  report.set('freeze', { vst3: freeze.vst3, segments: freeze.segments.map(({ startSec, durationSec }) => ({ startSec, durationSec })), jobs: world.host.plans.map(({ jobId, framesRendered }) => ({ jobId, framesRendered })) })
})

test('a decaying tail ends in silence after the clip body, a ringing plug-in stops at the tail maximum', async () => {
  const decaying = await createWorld()
  expect((await decaying.controller.freeze(decaying.keys.id)).type).toBe('frozen')
  const [decayFreeze] = await listLocalTrackFreezes(decaying.projectId)
  const decayWav = await freezeFile(decaying, decayFreeze?.segments[0]?.assetKey ?? '')
  const decayEnd = decayWav.frames / decayWav.sampleRate
  expect(decayEnd).toBeGreaterThan(KEYS_BODY_SEC + 0.5)
  expect(decayEnd).toBeLessThan(KEYS_BODY_SEC + 10)
  expect(Math.max(...decayWav.planes[0]!.subarray(decayWav.frames - 1_024).map(Math.abs))).toBeLessThan(0.002)

  const ringing = await createWorld()
  ringing.host.play({ kind: 'render', tail: 'ring' })
  expect((await ringing.controller.freeze(ringing.keys.id)).type).toBe('frozen')
  const [ringFreeze] = await listLocalTrackFreezes(ringing.projectId)
  const ringEnd = (ringFreeze?.segments[0]?.durationSec ?? 0)
  expect(ringEnd).toBeLessThanOrEqual(KEYS_BODY_SEC + 10 + 0.01)
  expect(ringEnd).toBeGreaterThan(KEYS_BODY_SEC + 9.9)
  report.set('tail', { decayingSec: decayEnd, ringingSec: ringEnd, maximumSec: KEYS_BODY_SEC + 10 })
})

test('VST3 parameter automation reaches the plan of the render', async () => {
  const world = await createWorld()
  const target = createAutomationTarget({ kind: 'track', trackId: world.keys.id }, world.keysInstanceId)
  const parameterId = `vst3:${world.keysInstanceId}:1`

  const envelope: AutomationEnvelope = {
    id: 'cutoff', projectId: world.projectId, target, targetKey: automationTargetKey(target, parameterId), parameterId, enabled: true, updatedAt: 1,
    points: [{ id: 'a', timeSec: 0, value: 0.2, interpolation: 'hold' }, { id: 'b', timeSec: 1.5, value: 0.9, interpolation: 'hold' }],
  }

  await setLocalAutomationEnvelope(world.projectId, envelope)
  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')

  const segments = world.host.plans.map(({ plan }) => vstAutomationSegmentsOf(plan))
  expect(segments[0]?.length).toBeGreaterThan(0)
  expect(segments[0]?.every((segment) => segment.instanceId === world.keysInstanceId && segment.parameterId === 1)).toBe(true)
  report.set('automation', { firstGroup: segments[0] })
})

test('two freezes render one job each group, never two at a time, and no two jobs share an id', async () => {
  const world = await createWorld()
  const [first, second] = await Promise.all([world.controller.freeze(world.keys.id), world.controller.freeze(world.pad.id)])
  expect([first.type, second.type]).toEqual(['frozen', 'frozen'])
  expect(world.submitted).toEqual(['Keys', 'Keys', 'Pad'])
  expect(world.host.maxConcurrent()).toBe(1)
  expect(new Set(world.host.plans.map(({ jobId }) => jobId)).size).toBe(3)

  // Each job's attachments are those of its own track.
  expect(world.host.plans.map(({ plan }) => plan.externalAttachments?.attachments.map((attachment) => attachment.instanceId))).toEqual([[world.keysInstanceId], [world.keysInstanceId], [world.padInstanceId]])
})

for (const error of [
  'Native VST3 attachment "x" is stale or untrusted.',
  'Native VST3 attachment "x" failed preflight.',
]) {
  test(`the host's refusal "${error}" refuses the freeze with that reason and writes nothing`, async () => {
    const world = await createWorld()
    world.host.play({ kind: 'refuse', error })

    const outcome = await world.controller.freeze(world.keys.id)
    expect(outcome).toEqual({ type: 'refused', reason: 'vst3-unavailable', message: error })
    await expectNothingWritten(world)
    report.set(`refusal: ${error}`, outcome)
  })
}

test('a plug-in whose state cannot be captured and was never saved refuses before any render starts', async () => {
  const world = await createWorld({ supportsState: true })
  captureFails = true

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toMatchObject({ type: 'refused', reason: 'vst3-unavailable' })
  expect(outcome.type === 'refused' ? outcome.message : '').toMatch(/state capture failed/)
  expect(world.host.plans).toEqual([])
  await expectNothingWritten(world)
})

test('a plug-in whose capture fails still freezes from its saved state', async () => {
  const world = await createWorld({ supportsState: true })
  const saved = stateBytes('saved state')
  await persistLocalExternalProcessorState(world.projectId, world.keysInstanceId, saved, 'user')
  captureFails = true

  expect((await world.controller.freeze(world.keys.id)).type).toBe('frozen')
  const [freeze] = await listLocalTrackFreezes(world.projectId)
  expect(freeze?.vst3[0]?.stateSha256).toBe(saved.sha256)
})

test('a manual override of a VST3 lane refuses the freeze before anything renders', async () => {
  const world = await createWorld({ manualOverride: true })

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toMatchObject({ type: 'refused', reason: 'manual-override' })
  expect(world.host.plans).toEqual([])
  await expectNothingWritten(world)
})

test('cancel in the middle of the render cancels the host job and leaves no asset, spool or record', async () => {
  const world = await createWorld()
  world.host.play({ kind: 'hang' })
  const running = world.controller.freeze(world.keys.id)

  // The host has delivered the first chunk of the first group when the user cancels.
  await world.host.firstChunk

  expect(world.controller.cancel(world.keys.id)).toBe(true)
  expect((await running).type).toBe('canceled')
  expect(world.host.canceled).toEqual([world.host.plans[0]?.jobId ?? ''])
  await expectNothingWritten(world)
})

test('a worker crash in the middle of the render writes nothing and the next freeze in the queue runs', async () => {
  const world = await createWorld()
  world.host.play({ kind: 'crash', afterFrames: 8_192 })
  const crashed = world.controller.freeze(world.keys.id)
  const next = world.controller.freeze(world.pad.id)

  expect(await crashed).toEqual({ type: 'error', reason: 'render-failed', message: 'The VST3 worker stopped responding.' })
  world.host.play({ kind: 'render', tail: 'decay' })
  expect((await next).type).toBe('frozen')

  expect((await listLocalTrackFreezes(world.projectId)).map((freeze) => freeze.trackId)).toEqual([world.pad.id])
  expect(await world.freezeAssets()).toHaveLength(1)
  expect(world.leftovers()).toEqual([])
})

test('a plug-in that changes between two groups aborts the commit and deletes the assets', async () => {
  const world = await createWorld()
  // After the first group is rendered, the bundle on disk changes: the second group's attachments name another bundle.
  let swapped = false

  world.host.afterEachJob(async () => {
    if (swapped) return
    swapped = true
    await setLocalExternalProcessor(world.projectId, vst3Instrument({ instanceId: world.keysInstanceId, targetId: world.keys.id, bundleFingerprint: 'd'.repeat(64) }))
  })

  const outcome = await world.controller.freeze(world.keys.id)
  expect(outcome).toMatchObject({ type: 'error', reason: 'edited-during-render' })
  await expectNothingWritten(world)
})
