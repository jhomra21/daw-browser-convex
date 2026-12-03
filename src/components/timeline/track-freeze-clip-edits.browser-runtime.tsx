// Clip edits on a frozen track, played through the real playback compile and engine and driven through the real Timeline.
// Each scripted edit (move, trim, extend, split, duplicate, delete) is the clip list the repository holds after the edit; the frozen
// track must play exactly the window of the freeze file that a plain clip of the same window plays. The last phase mounts the
// Timeline for the screenshots and the refusal of a paste the freeze has no window for.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { frozenEditRefusalMessages } from '@daw-browser/control-core'
import type { JsonValue } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { listLocalTrackFreezes, setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { bodySec, captureSec, clipStartSec, freezeOf, freezeWav, measure, nullResidualDb, playScenario, rate, renderedBpm, sleep, tailSec, type Pcm } from '~/components/timeline/track-freeze-rig'
import { createSignal } from 'solid-js'

type Edit = { name: string; frozen: Track['clips']; expected: Track['clips']; captureSec?: number }

const midiClip = (id: string, startSec: number, duration: number, offsetBeats = 0): Track['clips'][number] => ({
  id, historyRef: id, name: id, startSec, duration, color: '#888888', midi: { wave: 'sine', notes: [] }, midiOffsetBeats: offsetBeats,
})

const edgeFade = (side: 'in' | 'out') => ({ fadeInSec: side === 'in' ? 0.002 : 0, fadeOutSec: side === 'out' ? 0.002 : 0, fadeInCurve: 0, fadeOutCurve: 0 })

// The step between neighbouring samples of the left channel, the largest one in the capture, in dBFS.
const maxStepDb = (pcm: Pcm) => {
  let step = 0

  for (let index = 1; index < pcm.left.length; index += 1) step = Math.max(step, Math.abs(pcm.left[index]! - pcm.left[index - 1]!))

  return step === 0 ? null : Math.round(20 * Math.log10(step) * 10) / 10
}

// Where the cut lands at the top of the 440 Hz wave, the worst case for a click.
const edgeTrimSec = 1.00057

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Track freeze clip edits')
    const projectId = project.id
    const sourceOf = async (sourceKind: 'freeze' | 'upload') => createLocalAsset({ projectId, file: freezeWav(), metadata: { sourceKind, durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    const freezeAsset = await sourceOf('freeze')
    const plainAsset = await sourceOf('upload')
    const [bpm] = createSignal(renderedBpm)

    // A plain clip of the same file window: what the frozen track is expected to play.
    const expectedClip = (id: string, startSec: number, duration: number, bufferOffsetSec: number, fades?: ReturnType<typeof edgeFade>): Track['clips'][number] => {
      const clip: Track['clips'][number] = {
        id, name: id, startSec, duration, color: '#888888', sourceAssetKey: plainAsset.id, sourceDurationSec: bodySec + tailSec,
        sourceSampleRate: rate, sourceChannelCount: 2, bufferOffsetSec,
      }

      if (fades) clip.fades = fades

      return clip
    }

    const whole = bodySec + tailSec

    const edits: Edit[] = [
      { name: 'unedited', frozen: [midiClip('a', clipStartSec, bodySec)], expected: [expectedClip('a', clipStartSec, whole, 0)] },
      { name: 'move', frozen: [midiClip('a', 1, bodySec)], expected: [expectedClip('a', 1, whole, 0)] },
      { name: 'trim-end', frozen: [midiClip('a', clipStartSec, edgeTrimSec)], expected: [expectedClip('a', clipStartSec, edgeTrimSec, 0, edgeFade('out'))] },
      { name: 'trim-start', frozen: [midiClip('a', 1, 1, 2)], expected: [expectedClip('a', 1, 1.5, 1, edgeFade('in'))] },
      { name: 'extend-past-the-body', frozen: [midiClip('a', clipStartSec, 3)], expected: [expectedClip('a', clipStartSec, whole, 0)] },
      { name: 'split', frozen: [midiClip('a', clipStartSec, 1), midiClip('b', clipStartSec + 1, 1, 2)], expected: [expectedClip('a', clipStartSec, whole, 0)] },
      { name: 'duplicate', frozen: [midiClip('a', clipStartSec, bodySec), midiClip('copy', 3.2, bodySec)], expected: [expectedClip('a', clipStartSec, whole, 0), expectedClip('copy', 3.2, whole, 0)], captureSec: 6.3 },
      { name: 'delete', frozen: [], expected: [] },
    ]

    const played: Record<string, JsonValue> = {}
    const pcms = new Map<string, Pcm>()

    for (const edit of edits) {
      const freeze = { ...freezeOf('keys', freezeAsset.id), clipWindowIds: Object.fromEntries(edit.frozen.map((clip) => [clip.id, 'w'])) }
      const input = { projectId, bpm, captureSec: edit.captureSec ?? captureSec }
      const frozenRun = await playScenario({ ...input, tracks: () => [{ id: 'keys', name: 'keys', kind: 'instrument', volume: 1, freeze, clips: edit.frozen }] })
      const referenceRun = await playScenario({ ...input, tracks: () => [{ id: 'ref', name: 'ref', kind: 'audio', volume: 1, clips: edit.expected }] })
      const residual = nullResidualDb(frozenRun.pcm, referenceRun.pcm)
      pcms.set(edit.name, frozenRun.pcm)

      results[`${edit.name}-plays-the-expected-file-window`] = edit.expected.length === 0 ? measure(frozenRun.pcm).peak === 0 : (residual ?? 0) < -60
      results[`${edit.name}-has-no-fault`] = frozenRun.faults.length === 0 && referenceRun.faults.length === 0
      played[edit.name] = { nullResidualDb: residual === null ? null : Math.round(residual * 10) / 10, ...measure(frozenRun.pcm), faults: frozenRun.faults }
    }

    // The click at a hard trim edge: the same cut played as a plain clip with no fade is what the frozen track did before the edge fade.
    const unfadedEdge = await playScenario({ projectId, bpm, tracks: () => [{ id: 'ref', name: 'ref', kind: 'audio', volume: 1, clips: [expectedClip('a', clipStartSec, edgeTrimSec, 0)] }] })
    const naturalStepDb = maxStepDb(pcms.get('unedited')!)
    const unfadedStepDb = maxStepDb(unfadedEdge.pcm)
    const fadedStepDb = maxStepDb(pcms.get('trim-end')!)

    results['an-unfaded-hard-cut-would-click'] = unfadedStepDb !== null && unfadedStepDb > -40 && unfadedStepDb > (naturalStepDb ?? 0) + 6
    results['the-faded-trim-edge-steps-no-more-than-the-wave-itself'] = fadedStepDb !== null && naturalStepDb !== null && fadedStepDb <= naturalStepDb + 0.5
    data.edits = played
    data.edge = { edgeFadeSec: 0.002, cutAtWaveTop: true, naturalMaxStepDbfs: naturalStepDb, unfadedCutMaxStepDbfs: unfadedStepDb, fadedCutMaxStepDbfs: fadedStepDb, clickThresholdDbfs: -40 }
    await timelinePhase(results, data)
    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

const until = async (condition: () => boolean, what: string) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await sleep(50)

  if (!condition()) throw new Error(`${what} did not settle.`)
}

const press = (target: Element | Window, key: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }))

const trackNamed = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)

const timelinePhase = async (results: Record<string, boolean>, data: Record<string, JsonValue>) => {
  const project = await createLocalProject('Frozen clip edit UI')
  const repository = createLocalTimelineRepository(project.id)
  const asset = await createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
  const midi = { wave: 'sine' as const, notes: [] }
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const plain = await repository.createTrack({ name: 'Plain', kind: 'instrument' })
  const keysClip = await repository.createClip({ trackId: keys.id, startSec: clipStartSec, duration: 1, name: 'Keys', midi })
  const plainClip = await repository.createClip({ trackId: plain.id, startSec: clipStartSec, duration: bodySec, name: 'Plain', midi })
  await setLocalTrackFreeze(project.id, freezeOf(keys.id, asset.id, renderedBpm, bodySec, tailSec, keysClip.historyRef))

  // Edits of the frozen clip through the repository the UI writes with: a split half and a copy carry the source window, a foreign clip is refused.
  const half = await repository.createClip({ trackId: keys.id, startSec: clipStartSec + 1, duration: 1, name: 'Keys', midi, midiOffsetBeats: 2, freezeSourceClipKey: keysClip.historyRef })
  await repository.updateClip({ clipId: keysClip.id, duration: 0.8 })
  await repository.moveClips([{ clipId: half.id, trackId: keys.id, startSec: 4 }])
  const copy = await repository.createClip({ trackId: keys.id, startSec: 6, duration: 1, name: 'Keys', midi, freezeSourceClipKey: keysClip.historyRef })
  const refused = await repository.createClip({ trackId: keys.id, startSec: 9, duration: 1, name: 'Foreign', midi }).then(() => '', (error: Error) => error.message)
  const gainRefused = await repository.updateClip({ clipId: keysClip.id, gain: 0.5 }).then(() => '', (error: Error) => error.message)
  await repository.deleteClip(copy.id)
  const windows = (await listLocalTrackFreezes(project.id))[0]?.clipWindowIds ?? {}

  results['split-and-copy-carry-the-source-window'] = windows[half.historyRef] === windows[keysClip.historyRef] && windows[copy.historyRef] === windows[keysClip.historyRef] && windows[keysClip.historyRef] !== undefined
  results['a-clip-without-a-window-is-refused-with-the-shared-message'] = refused === frozenEditRefusalMessages['windowless-clip']
  results['a-gain-edit-is-refused-with-the-shared-message'] = gainRefused === frozenEditRefusalMessages['locked-clip-setting']
  data.repositoryEdits = { windows, refused, gainRefused }

  await setLocalTrackFreeze(project.id, freezeOf(plain.id, asset.id, renderedBpm, bodySec, tailSec, 'another-clip'))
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
  await until(() => trackNamed('Keys') !== undefined && document.querySelector(`[data-timeline-clip-id="${plainClip.id}"]`) !== null, 'The timeline')
  await sleep(1_500)
  const lane = document.querySelector(`[data-timeline-track-lane="${keys.id}"]`)
  results['the-frozen-lane-shows-clips-and-a-tail'] = (lane?.querySelectorAll('[data-frozen-clip]').length ?? 0) >= 1 && (lane?.querySelectorAll('[data-frozen-tail]').length ?? 0) >= 1

  // Plain's only clip has no window in its freeze, so a copy of it has none either and pasting it is refused.
  const dialogText = () => document.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent ?? ''
  const clipElement = document.querySelector<HTMLElement>(`[data-timeline-clip-id="${plainClip.id}"]`)
  const box = clipElement?.getBoundingClientRect()
  const pointer = (type: string) => clipElement?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: (box?.left ?? 0) + 20, clientY: (box?.top ?? 0) + 10 }))
  pointer('pointerdown')
  pointer('pointerup')
  await sleep(300)
  await sleep(500)
  press(document.querySelector(`[data-timeline-clip-id="${plainClip.id}"]`) ?? window, 'c')
  const before = (await repository.loadSnapshot()).clips.filter((clip) => clip.trackId === plain.id).length
  press(document.querySelector(`[data-timeline-clip-id="${plainClip.id}"]`) ?? window, 'v')
  await until(() => dialogText().includes(frozenEditRefusalMessages['windowless-clip']), 'The paste refusal')
  const after = (await repository.loadSnapshot()).clips.filter((clip) => clip.trackId === plain.id).length
  results['a-paste-without-a-window-shows-the-shared-refusal-and-creates-nothing'] = after === before
  const lockBox = document.querySelector('[data-frozen-device-lock]')?.getBoundingClientRect()
  data.layout = { innerWidth: window.innerWidth, innerHeight: window.innerHeight, lock: lockBox ? { top: lockBox.top, height: lockBox.height, left: lockBox.left, width: lockBox.width } : null }
  data.pasteRefusal = { dialog: dialogText(), clipsBefore: before, clipsAfter: after }

  const closeDialog = async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.querySelector('[role="dialog"], [role="alertdialog"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await sleep(500)
  }

  const showSection = async (name: string) => {
    if (name === 'foreign-paste-refusal') {
      if (!dialogText().includes(frozenEditRefusalMessages['windowless-clip'])) press(document.querySelector(`[data-timeline-clip-id="${plainClip.id}"]`) ?? window, 'v')
      await until(() => dialogText().includes(frozenEditRefusalMessages['windowless-clip']), 'The paste refusal')
    } else {
      await closeDialog()
      trackNamed('Keys')?.click()
      await until(() => name !== 'locked-device-panel' || document.querySelector('[data-frozen-device-lock]') !== null, 'The device lock')
      document.querySelector('[data-frozen-device-lock]')?.scrollIntoView({ block: 'center' })
      await sleep(400)
    }

    Object.defineProperty(window, '__browserFixtureShown', { value: name, configurable: true })
  }

  Object.defineProperty(window, '__showFixtureSection', { value: (name: string) => { void showSection(name) } })
}

void run()
