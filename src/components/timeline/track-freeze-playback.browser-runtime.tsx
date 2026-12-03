// Page side of the frozen-track playback E2E (driver: track-freeze-playback.browser.test.ts).
//
// How frozen playback could fail, and the scenario that catches each. Every scenario runs the real playback compile, the real
// useTimelinePlayback, the real portable controller, the WASM core and a real AudioContext in Chromium; the output is captured
// sample by sample from a worklet tap on the context destination.
//
// Playback
// - a frozen track is silent, or plays through its devices again               -> rendered tempo: peak and RMS match the unfrozen reference of the same file
// - the freeze file is read from the wrong offset                               -> null residual against the reference is below -60 dB
// - the tail is missing or cut                                                  -> the audible span at the rendered tempo is body plus tail
// - mixer edits are ignored by a frozen track                                   -> volume 0.5 halves the peak
// - a missing freeze asset crashes playback or plays something else             -> peak 0, no fault
// Tempo
// - the rendered tempo still prepares stretch assets                            -> zero stretch clips and zero warped source resolutions
// - another tempo prepares more or fewer than one stretch per derived clip      -> prepared stretch clips equal the derived clips
// - a faster or slower project tempo plays the file at the rendered speed       -> the audible span scales with the tempo ratio
// - a tempo change while playing stops or glitches the session                  -> output keeps sounding across the change, no fault, compile saw both tempos
// - play after a tempo change waits for the stretch of the frozen audio          -> prepared ahead in the background: play starts in the normal budget (60 s and 180 s tracks)
// - play pressed while the stretch is still preparing waits for it               -> it starts at once; the frozen track is silent until its stretch is ready, then sounds
// Browser VST3 rules
// - a frozen VST3 track is still left out of a browser session                  -> compile membership
// - a track routed into a frozen VST3 track is still silenced                   -> compile membership
// - an unfrozen VST3 track, or what routes into it, starts playing              -> still left out
// - the desktop compile still hosts the frozen track's VST3                     -> a project with only a frozen VST3 track needs no native playback
// Export
// - a project whose only VST3 track is frozen refuses to export in the browser   -> prepareTimelineExport resolves with audio clips and no device rows
// Header, lanes and device panel (the real Timeline over a seeded local project)
// - a frozen VST3 track still says "Desktop only"                                -> its header says "Frozen · N BPM" and is not dimmed
// - the tempo it was frozen at, or the quality warning, is not shown             -> "Frozen · 80 BPM" with the 0.75x to 1.33x warning at 120 BPM
// - a missing freeze file looks like any frozen track                            -> "Frozen audio missing"
// - a frozen lane and its tail look like any other lane                          -> lane, clip and tail markers, none on an unfrozen lane
// - devices of a frozen track look editable                                      -> the device lock is on the panel of a frozen track only
import '~/index.css'
import { createRoot, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createLocalAssetId } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import type { JsonValue } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { createPlaybackSnapshotCompiler } from '~/components/timeline/create-playback-snapshot-compiler'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createExportQueue } from '~/lib/export/export-queue'
import { createTimelineExportService } from '~/lib/export/timeline-export-service'
import { createLocalExternalProcessorCache, setLocalExternalProcessor } from '~/lib/external-plugins'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createFrozenStretchPrewarm } from '~/lib/freeze/frozen-stretch-prewarm'
import { createAudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import { setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

import { rate, renderedBpm, clipStartSec, bodySec, tailSec, sleep, freezeWav, measure, nullResidualDb, vst3, freezeOf, keysTrack, audioTrack, playScenario, type Run } from '~/components/timeline/track-freeze-rig'

const dbOrNull = (value: number | null) => value === null ? null : Math.round(value * 10) / 10

const membershipOf = async (projectId: string, browserSession: boolean, tracks: Track[]) => {
  const [volume] = createSignal(1)

  const compile = createPlaybackSnapshotCompiler({
    projectId: () => projectId, userId: () => '', fullView: { data: undefined }, renderTracks: () => tracks, bpm: () => renderedBpm,
    sidechainRoutes: () => [], masterVolume: { volume }, effectsExportSnapshot: () => undefined, processorEdits: { sequence: () => 0 },
    localExternalProcessors: createLocalExternalProcessorCache(), browserSession, playbackRevision: () => 1, heldValues: () => new Map(),
  })

  const result = await compile({ state: 'stopped', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 }, undefined, () => [])

  if (!result.supported) throw new Error(result.reasons.join('; '))

  return {
    names: result.snapshot.tracks.map((track) => track.name).sort(),
    attachments: result.snapshot.nativeExternalAttachmentPlan?.attachments.map((attachment) => attachment.instanceId) ?? [],
    requiresNativePlayback: result.snapshot.requiresNativePlayback === true,
  }
}

// ---- the real Timeline: headers, lanes and the device panel of a seeded local project ----
const headers = () => Object.fromEntries([...document.querySelectorAll('[data-track-name]')].map((name) => {
  const notice = name.parentElement?.querySelector('[role="status"][title]')
  const row = name.closest('.track-row-divider')

  return [name.textContent ?? '', {
    label: notice?.textContent ?? '',
    title: notice?.getAttribute('title') ?? '',
    dimmed: row instanceof HTMLElement && getComputedStyle(row).opacity !== '1',
  }]
}))

const until = async (condition: () => boolean, what: string) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await sleep(50)

  if (!condition()) throw new Error(`${what} did not settle.`)
}

const headerPhase = async (results: Record<string, boolean>, data: Record<string, JsonValue>) => {
  const project = await createLocalProject('Frozen headers')
  const repository = createLocalTimelineRepository(project.id)
  const file = (sourceKind: 'freeze') => createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind, durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
  const midi = { wave: 'sine' as const, notes: [] }

  // The plug-in goes in first: a frozen track refuses new devices.
  const frozenTrack = async (name: string, bpm: number, assetKey: string, withVst3 = false) => {
    const track = await repository.createTrack({ name, kind: 'instrument' })
    const clip = await repository.createClip({ trackId: track.id, startSec: clipStartSec, duration: bodySec, name, midi })

    if (withVst3) await setLocalExternalProcessor(project.id, vst3(track.id, crypto.randomUUID()))
    await setLocalTrackFreeze(project.id, freezeOf(track.id, assetKey, bpm, bodySec, tailSec, clip.historyRef))

    return track
  }

  const keys = await frozenTrack('Keys', renderedBpm, (await file('freeze')).id, true)
  const lostAsset = await file('freeze')
  await frozenTrack('Lost', renderedBpm, lostAsset.id)
  await frozenTrack('Slow', 80, (await file('freeze')).id)
  const plain = await repository.createTrack({ name: 'Plain', kind: 'audio' })
  await (await openLocalProjectDb(project.id)).delete('assets', lostAsset.id)
  await setLocalExternalProcessor(project.id, vst3(plain.id, crypto.randomUUID()))

  history.replaceState(null, '', `?timeline&projectId=${project.id}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], null)

  const route = createRootRoute({
    component: () => <QueryClientProvider client={client}>
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            <Timeline bootstrapIfEmpty={false} dashboardEnabled={false} dashboardView={() => null} setDashboardParam={() => {}} />
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    </QueryClientProvider>,
  })

  render(() => <RouterProvider router={createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })} />, document.body)
  await until(() => 'Plain' in headers(), 'The track headers')
  // The notices read the project's files asynchronously; give them time to land before reading the headers.
  await sleep(2_000)
  const shown = headers()
  const lane = (trackId: string) => document.querySelector(`[data-timeline-track-lane="${trackId}"]`)

  const selectTrack = async (name: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)

    button?.click()
    await sleep(500)
  }

  const panelLock = async (name: string) => {
    await selectTrack(name)

    return document.querySelector('[data-frozen-device-lock]') !== null
  }

  const lockedOnFrozen = await panelLock('Keys')
  const lockedOnPlain = await panelLock('Plain')

  results['a-frozen-vst3-track-header-says-frozen-at-bpm-and-is-not-dimmed'] = shown.Keys?.label === 'Frozen · 120 BPM' && !shown.Keys.dimmed
  results['an-unfrozen-vst3-track-header-still-says-desktop-only'] = shown.Plain?.label === 'Desktop only' && !!shown.Plain.dimmed
  results['a-missing-freeze-file-says-frozen-audio-missing'] = shown.Lost?.label === 'Frozen audio missing'
  results['a-freeze-outside-the-quality-range-warns'] = shown.Slow?.label === 'Frozen · 80 BPM' && shown.Slow.title.includes('0.75x to 1.33x')
  results['a-frozen-lane-clip-and-tail-are-marked'] = lane(keys.id)?.hasAttribute('data-frozen-lane') === true
    && lane(keys.id)?.querySelectorAll('[data-frozen-clip]').length === 1 && lane(keys.id)?.querySelectorAll('[data-frozen-tail]').length === 1
  results['an-unfrozen-lane-is-not-marked'] = lane(plain.id)?.hasAttribute('data-frozen-lane') === false && lane(plain.id)?.querySelector('[data-frozen-clip],[data-frozen-tail]') === null
  results['the-device-panel-is-locked-for-a-frozen-track-only'] = lockedOnFrozen && !lockedOnPlain
  data.headers = shown
  data.panel = { lockedOnFrozen, lockedOnPlain }
}


// Tempo change, then play: the stretch of a frozen track is prepared ahead of play, so play does not wait for it.
const firstSoundSec = (pcm: { left: Float32Array }) => {
  const index = pcm.left.findIndex((value) => Math.abs(value) > 0.05)

  return index < 0 ? null : Math.round(index / rate * 10) / 10
}

const prewarmPhase = async (projectId: string, baselineStartMs: number, results: Record<string, boolean>, data: Record<string, JsonValue>) => {
  const resolveSource = createAudioPcmSourceResolver({ projectId: () => projectId })
  const report: Record<string, JsonValue> = {}

  // Tempos the earlier scenarios did not use, so no stretch of theirs is in the cache.
  for (const { audioSec, ready, inFlight, adoption } of [{ audioSec: 60, ready: 102, inFlight: 138, adoption: 114 }, { audioSec: 180, ready: 105, inFlight: 135, adoption: undefined }]) {
    const body = audioSec - 5
    const asset = await createLocalAsset({ projectId, file: freezeWav(body, 5), metadata: { sourceKind: 'freeze', durationSec: audioSec, sampleRate: rate, channelCount: 2 } })
    const tracks = () => [keysTrack('keys', freezeOf('keys', asset.id, renderedBpm, body, 5), {}, body)]
    const [tempo, setTempo] = createSignal(renderedBpm)
    let dispose: () => void = () => undefined
    const prewarm = createRoot((root) => { dispose = root; return createFrozenStretchPrewarm({ tracks, bpm: tempo, resolveSource }) })
    const entry: Record<string, JsonValue> = {}

    setTempo(ready)
    flush()
    const changedAt = performance.now()
    await prewarm.settled()
    entry.prepareInBackgroundMs = Math.round(performance.now() - changedAt)
    const afterReady = await playScenario({ projectId, tracks, bpm: tempo, captureSec: 0.6, prewarm })
    entry.startMsAfterPrewarm = Math.round(afterReady.startMs)
    entry.peakAfterPrewarm = measure(afterReady.pcm).peak
    entry.faultsAfterPrewarm = afterReady.faults

    setTempo(inFlight)
    flush()
    const whilePreparing = await playScenario({ projectId, tracks, bpm: tempo, captureSec: 0.6, prewarm })
    entry.startMsWhilePreparing = Math.round(whilePreparing.startMs)
    entry.peakWhilePreparing = measure(whilePreparing.pcm).peak
    entry.faultsWhilePreparing = whilePreparing.faults
    await prewarm.settled()

    if (adoption) {
      setTempo(adoption)
      flush()
      const sounding = await playScenario({ projectId, tracks, bpm: tempo, captureSec: 18, prewarm })
      entry.startMsPlayedDuringPreparation = Math.round(sounding.startMs)
      entry.firstSoundSecAfterPlay = firstSoundSec(sounding.pcm)
      entry.faultsPlayedDuringPreparation = sounding.faults
    }

    report[String(audioSec)] = entry
    results[`${audioSec}s-prewarmed-track-starts-in-the-normal-budget`] = afterReady.startMs <= baselineStartMs + 1_000 && afterReady.faults.length === 0
    results[`${audioSec}s-prewarmed-track-sounds-at-the-new-tempo`] = measure(afterReady.pcm).peak > 0.2
    results[`${audioSec}s-play-during-preparation-does-not-wait`] = whilePreparing.startMs <= baselineStartMs + 1_000 && whilePreparing.faults.length === 0
    results[`${audioSec}s-the-frozen-track-is-silent-until-its-stretch-is-ready`] = measure(whilePreparing.pcm).peak === 0

    if (adoption) results['60s-the-frozen-track-sounds-once-its-stretch-is-ready'] = typeof entry.firstSoundSecAfterPlay === 'number' && entry.firstSoundSecAfterPlay > 1 && entry.faultsPlayedDuringPreparation instanceof Array && entry.faultsPlayedDuringPreparation.length === 0
    dispose()
  }

  data.prewarm = { baselineStartMs: Math.round(baselineStartMs), perLength: report }
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Track freeze playback')
    const projectId = project.id
    const freezeAsset = await createLocalAsset({ projectId, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    const plainAsset = await createLocalAsset({ projectId, file: freezeWav(), metadata: { sourceKind: 'upload', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    await setLocalExternalProcessor(projectId, vst3('keys', crypto.randomUUID()))
    const [bpm, setBpm] = createSignal(renderedBpm)

    const frozen = () => [keysTrack('keys', freezeOf('keys', freezeAsset.id))]
    const reference = () => [audioTrack('ref', plainAsset.id)]

    const atRendered = await playScenario({ projectId, tracks: frozen, bpm })
    const referenceRun = await playScenario({ projectId, tracks: reference, bpm })
    const renderedMeasure = measure(atRendered.pcm)
    const referenceMeasure = measure(referenceRun.pcm)
    const halfVolume = await playScenario({ projectId, tracks: () => [keysTrack('keys', freezeOf('keys', freezeAsset.id), { volume: 0.5 })], bpm })
    const missing = await playScenario({ projectId, tracks: () => [keysTrack('keys', freezeOf('keys', createLocalAssetId()))], bpm })

    // Tempo: 0.9x and 1.1x of the rendered tempo, each against the same file warped as one stretch clip.
    const tempoRuns: { ratio: number; frozen: Run; reference: Run }[] = []

    for (const ratio of [0.9, 1.1]) {
      setBpm(Math.round(renderedBpm * ratio))
      flush()

      tempoRuns.push({
        ratio,
        frozen: await playScenario({ projectId, tracks: frozen, bpm }),
        reference: await playScenario({
          projectId,
          tracks: () => [audioTrack('ref', plainAsset.id, {}, { audioWarp: { enabled: true, mode: 'stretch', sourceBpm: renderedBpm }, duration: (bodySec + tailSec) / ratio })],
          bpm,
        }),
      })
    }

    setBpm(renderedBpm)
    flush()
    const duringPlayback = await playScenario({ projectId, tracks: frozen, bpm, changeBpmAfterSec: { after: 1, to: setBpm } })

    results['the-rendered-tempo-plays-the-frozen-file'] = atRendered.faults.length === 0 && renderedMeasure.peak > 0.45 && Math.abs(renderedMeasure.peak - referenceMeasure.peak) < 0.01
    results['the-rendered-tempo-null-residual-is-below-minus-60-db'] = (nullResidualDb(atRendered.pcm, referenceRun.pcm) ?? 0) < -60
    results['the-audible-span-is-body-plus-tail'] = Math.abs(renderedMeasure.audibleSec - (bodySec + tailSec)) < 0.06
    results['the-rendered-tempo-prepares-no-stretch'] = atRendered.stretchClips === 0 && atRendered.warpedResolutions === 0
    results['a-mixer-edit-reaches-a-frozen-track'] = Math.abs(measure(halfVolume.pcm).peak - renderedMeasure.peak / 2) < 0.01
    results['a-missing-freeze-asset-is-silent-without-a-fault'] = measure(missing.pcm).peak === 0 && missing.faults.length === 0
    results['the-frozen-track-is-in-the-browser-session'] = atRendered.sessionTrackNames.join() === 'keys'

    for (const { ratio, frozen: frozenRun, reference: warpedRun } of tempoRuns) {
      const key = String(ratio).replace('.', '-')
      const expectedSpan = ratio < 1 ? bodySec : (bodySec + tailSec) / ratio
      results[`${key}x-faults-none`] = frozenRun.faults.length === 0
      results[`${key}x-prepares-one-stretch-per-derived-clip`] = frozenRun.stretchClips === (ratio < 1 ? 1 : 2) && frozenRun.warpedResolutions >= frozenRun.stretchClips
      results[`${key}x-audible-span-follows-the-tempo-ratio`] = Math.abs(measure(frozenRun.pcm).audibleSec - expectedSpan) < 0.08
      // A stretched pure tone shifts in phase from one stretch to the next, so the sample null of two stretches says little; the level is what must agree.
      results[`${key}x-level-matches-the-warped-file`] = Math.abs(measure(frozenRun.pcm).rms / measure(warpedRun.pcm).rms - 1) < 0.1
    }

    // Prepare cost: starting a 60 s frozen track at another tempo, against starting it at the rendered tempo.
    const longBody = 55
    const longAsset = await createLocalAsset({ projectId, file: freezeWav(longBody, 5), metadata: { sourceKind: 'freeze', durationSec: 60, sampleRate: rate, channelCount: 2 } })
    const longTracks = () => [keysTrack('keys', freezeOf('keys', longAsset.id, renderedBpm, longBody, 5), {}, longBody)]
    setBpm(renderedBpm)
    flush()
    const longAtRendered = await playScenario({ projectId, tracks: longTracks, bpm, captureSec: 0.5 })
    const longPrepare: { ratio: number; startMs: number; prepareMsPerAudioMinute: number; preparedStretchClips: number; faults: string[] }[] = []

    for (const ratio of [0.9, 1.1]) {
      setBpm(Math.round(renderedBpm * ratio))
      flush()
      const longRun = await playScenario({ projectId, tracks: longTracks, bpm, captureSec: 0.5 })
      longPrepare.push({ ratio, startMs: Math.round(longRun.startMs), prepareMsPerAudioMinute: Math.round(longRun.startMs - longAtRendered.startMs), preparedStretchClips: longRun.stretchClips, faults: longRun.faults })
    }

    setBpm(renderedBpm)
    flush()
    const changed = measure(duringPlayback.pcm)
    results['a-long-frozen-track-starts-at-another-tempo-without-a-fault'] = longPrepare.every((entry) => entry.faults.length === 0 && entry.preparedStretchClips === (entry.ratio < 1 ? 1 : 2))
    results['a-tempo-change-during-playback-adopts-without-a-fault'] = duringPlayback.faults.length === 0 && duringPlayback.compiledBpms.includes(132) && changed.peak > 0.2 && changed.longestGapSec < 0.01

    await prewarmPhase(projectId, longAtRendered.startMs, results, data)

    // Browser VST3 rules: membership of the browser and desktop compiles.
    await setLocalExternalProcessor(projectId, vst3('plain', crypto.randomUUID()))

    const membership = [
      keysTrack('keys', freezeOf('keys', freezeAsset.id)),
      audioTrack('plain', plainAsset.id),
      audioTrack('into-keys', plainAsset.id, { outputTargetId: 'keys' }),
      audioTrack('into-plain', plainAsset.id, { outputTargetId: 'plain' }),
    ]

    const browserNames = await membershipOf(projectId, true, membership)
    const desktopNames = await membershipOf(projectId, false, membership)

    results['a-frozen-vst3-track-is-in-the-browser-compile'] = browserNames.names.includes('keys')
    results['a-track-routed-into-a-frozen-vst3-track-is-not-silenced'] = browserNames.names.includes('into-keys')
    results['an-unfrozen-vst3-track-and-what-routes-into-it-stay-out'] = !browserNames.names.includes('plain') && !browserNames.names.includes('into-plain')
    results['the-desktop-compile-keeps-every-track'] = desktopNames.names.length === 4

    // Export: the only VST3 track is frozen.
    const onlyFrozen = await createLocalProject('Frozen only export')
    const exportAsset = await createLocalAsset({ projectId: onlyFrozen.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    await setLocalExternalProcessor(onlyFrozen.id, vst3('keys', crypto.randomUUID()))
    // The desktop attachment plan cannot be built in a page without the native host, so the evidence is whether the session still needs it.
    const desktopFrozenOnly = await membershipOf(onlyFrozen.id, false, [keysTrack('keys', freezeOf('keys', exportAsset.id))])
    const desktopUnfrozenOnly = await membershipOf(onlyFrozen.id, false, [keysTrack('keys')])
    const queue = createExportQueue()

    const service = createTimelineExportService({
      queue, getProjectGeneration: () => 1, getTracks: () => [keysTrack('keys', freezeOf('keys', exportAsset.id))], getBpm: () => renderedBpm,
      getMasterVolume: () => 1, getProjectId: () => onlyFrozen.id, getUserId: () => undefined, getCloudRenderRows: () => undefined,
      getAutomationPatches: () => [], getEffectsExportSnapshot: () => undefined, getSidechainRoutes: () => [], loadCapturedClipBuffer: async () => ({ status: 'missing' }),
    })

    const prepared = await service.prepareTimelineExport({
      range: { mode: 'whole' }, formats: ['wav'],
      render: { sampleRate: rate, numberOfChannels: 2, normalization: { mode: 'none' }, tail: { mode: 'none' } },
      encoding: { bitrateByFormat: {}, wav: { codec: 'pcm-s16', dither: 'none' } },
    }).then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error: String(error) }))

    results['an-unfrozen-vst3-track-needs-native-playback-on-desktop'] = desktopUnfrozenOnly.requiresNativePlayback
    results['a-frozen-vst3-track-needs-no-native-playback-on-desktop'] = !desktopFrozenOnly.requiresNativePlayback && desktopFrozenOnly.names.join() === 'keys'
    results['a-project-whose-only-vst3-track-is-frozen-prepares-an-export'] = prepared.ok
      && prepared.value.snapshot.tracks[0]?.kind === 'audio'
      && prepared.value.snapshot.tracks[0].clips.length > 0
      && prepared.value.snapshot.tracks[0].clips.every((clip) => clip.sourceAssetKey === exportAsset.id)
    queue.dispose()

    data.recordedAt = new Date().toISOString()
    data.sampleRate = rate
    data.renderedBpm = renderedBpm
    data.perTrack = {
      frozen: { ...renderedMeasure, nullResidualDbVsReference: dbOrNull(nullResidualDb(atRendered.pcm, referenceRun.pcm)), preparedStretchClips: atRendered.stretchClips, warpedResolutions: atRendered.warpedResolutions, startMs: Math.round(atRendered.startMs) },
      reference: { ...referenceMeasure, startMs: Math.round(referenceRun.startMs) },
      frozenAtHalfVolume: measure(halfVolume.pcm),
      missingAsset: { ...measure(missing.pcm), faults: missing.faults },
      duringTempoChange: { ...changed, compiledBpms: duringPlayback.compiledBpms, faults: duringPlayback.faults },
    }
    // The short runs' start time over the rendered tempo, scaled to a minute: dominated by fixed set-up cost, see prepareCost for the slope.
    data.tempo = tempoRuns.map(({ ratio, frozen: frozenRun, reference: warpedRun }) => ({
      ratio, bpm: Math.round(renderedBpm * ratio), preparedStretchClips: frozenRun.stretchClips, warpedResolutions: frozenRun.warpedResolutions,
      audibleSec: measure(frozenRun.pcm).audibleSec, nullResidualDbVsWarpedFile: dbOrNull(nullResidualDb(frozenRun.pcm, warpedRun.pcm)),
      startMs: Math.round(frozenRun.startMs), prepareMsPerAudioMinute: Math.round((frozenRun.startMs - atRendered.startMs) / ((bodySec + tailSec) / 60)),
    }))
    data.prepareCost = { audioSec: 60, startMsAtRenderedTempo: Math.round(longAtRendered.startMs), atOtherTempos: longPrepare }
    data.membership = { browser: browserNames, desktop: desktopNames, desktopFrozenOnly, desktopUnfrozenOnly }

    if (!prepared.ok) data.exportError = prepared.error
    await headerPhase(results, data)
    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
