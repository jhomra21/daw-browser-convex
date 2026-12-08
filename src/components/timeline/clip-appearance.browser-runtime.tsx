// Page side of the clip appearance gallery (driver: clip-appearance.browser.test.ts).
//
// The real Timeline mounts over a local project holding the clip states the appearance rules cover: audio with fades and silent
// pads in light and dark clip colours, dense and sparse MIDI, a selected clip, a clip on a muted track and a narrow clip.
//
// How the contract could fail, and the scenario that catches each
// - The clip body lets the lane grid through          -> every-clip-body-is-opaque
// - The body or header colour is no longer distinct   -> header-strip-differs-from-the-body
// - Fade shading only shows on hover                  -> fade-shading-shows-without-hover
// - Collapsed group overview segments turn translucent -> group-overview-segments-are-opaque
// - A muted track looks like a live one               -> muted-track-clip-is-washed-out
// - A selected clip looks like an unselected one      -> selected-clip-body-differs
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const results: Record<string, boolean> = {}
const rate = 22_050
const sourceSec = 6

// A stereo 16-bit file: a tremolo-shaped tone with a transient every half second, so the envelope has peaks and valleys.
const sampleFile = () => {
  const frames = rate * sourceSec
  const bytes = new DataView(new ArrayBuffer(44 + frames * 4))
  const text = (offset: number, value: string) => [...value].forEach((char, index) => bytes.setUint8(offset + index, char.charCodeAt(0)))
  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 4, true); text(8, 'WAVE'); text(12, 'fmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 2, true); bytes.setUint32(24, rate, true)
  bytes.setUint32(28, rate * 4, true); bytes.setUint16(32, 4, true); bytes.setUint16(34, 16, true); text(36, 'data'); bytes.setUint32(40, frames * 4, true)

  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame / rate
    const hit = Math.exp(-((t % 0.5) * 9))
    const body = 0.45 + 0.35 * Math.sin(2 * Math.PI * 0.7 * t)
    const value = Math.max(-1, Math.min(1, (0.9 * hit + 0.5 * body) * Math.sin(2 * Math.PI * 180 * t)))
    bytes.setInt16(44 + frame * 4, value * 32767, true)
    bytes.setInt16(46 + frame * 4, value * 0.8 * 32767, true)
  }

  return new File([bytes.buffer], 'gallery.wav', { type: 'audio/wav' })
}

const denseNotes = Array.from({ length: 64 }, (_, index) => ({ id: 'd' + index, beat: index * 0.5, length: 0.4, pitch: 48 + ((index * 7) % 24), velocity: 1 }))

const sparseNotes = [
  { id: 's0', beat: 0, length: 2, pitch: 60, velocity: 1 },
  { id: 's1', beat: 4, length: 1, pitch: 67, velocity: 1 },
  { id: 's2', beat: 8, length: 3, pitch: 64, velocity: 1 },
]

const oneNote = [{ id: 'o0', beat: 1, length: 4, pitch: 64, velocity: 1 }]

const twoPitches = [
  { id: 't0', beat: 0, length: 2, pitch: 60, velocity: 1 },
  { id: 't1', beat: 2, length: 2, pitch: 62, velocity: 1 },
  { id: 't2', beat: 4, length: 2, pitch: 60, velocity: 1 },
]

const fadeEverywhere = { fadeInSec: 1, fadeOutSec: 1.2, fadeInCurve: 0, fadeOutCurve: 0 }

const clipEl = (id: string) => document.querySelector<HTMLElement>('[data-timeline-clip-id="' + id + '"]')
const groupLane = (groupId: string) => document.querySelector<HTMLElement>('[data-timeline-track-lane="' + groupId + '"]')
const bodyColor = (id: string) => getComputedStyle(clipEl(id) ?? document.body).backgroundColor

const main = async () => {
  const project = await createLocalProject('Clip appearance ' + crypto.randomUUID())
  const repository = createLocalTimelineRepository(project.id)

  const asset = await createLocalAsset({
    projectId: project.id,
    file: sampleFile(),
    metadata: { sourceKind: 'upload', durationSec: sourceSec, sampleRate: rate, channelCount: 2 },
  })

  const audio = (id: string, trackId: string, input: { startSec?: number; duration: number; color?: string; fades?: typeof fadeEverywhere; leftPadSec?: number; sourceSec?: number; name: string }) =>
    repository.createClip({
      id,
      trackId,
      startSec: input.startSec ?? 1,
      duration: input.duration,
      name: input.name,
      color: input.color ?? 'clip-audio',
      fades: input.fades,
      leftPadSec: input.leftPadSec,
      sourceAssetId: asset.id,
      sourceAssetKey: asset.id,
      sourceKind: 'upload',
      sourceDurationSec: input.sourceSec ?? sourceSec,
      sourceSampleRate: rate,
      sourceChannelCount: 2,
    })

  const tracks = {
    fades: await repository.createTrack({ name: 'Fades', kind: 'audio' }),
    pads: await repository.createTrack({ name: 'Pads', kind: 'audio' }),
    dense: await repository.createTrack({ name: 'Dense', kind: 'instrument' }),
    sparse: await repository.createTrack({ name: 'Sparse', kind: 'instrument' }),
    colors: await repository.createTrack({ name: 'Colors', kind: 'audio' }),
    muted: await repository.createTrack({ name: 'Muted', kind: 'audio', muted: true }),
    mutedMidi: await repository.createTrack({ name: 'Muted MIDI', kind: 'instrument', muted: true }),
    narrow: await repository.createTrack({ name: 'Narrow', kind: 'instrument' }),
    single: await repository.createTrack({ name: 'Single note', kind: 'instrument' }),
    group: await repository.createTrack({ name: 'Group', kind: 'audio', channelRole: 'group', collapsed: true }),
  }

  const groupChildren = {
    audio: await repository.createTrack({ name: 'In group audio', kind: 'audio', groupId: tracks.group.id }),
    midi: await repository.createTrack({ name: 'In group MIDI', kind: 'instrument', groupId: tracks.group.id }),
  }

  await audio('fades-green', tracks.fades.id, { duration: 5, fades: fadeEverywhere, name: 'Fades default' })
  await audio('fades-yellow', tracks.fades.id, { startSec: 7, duration: 5, color: '#f6e05e', fades: fadeEverywhere, name: 'Fades light yellow' })
  await audio('pad-both', tracks.pads.id, { duration: 6, leftPadSec: 1.2, sourceSec: 3, fades: fadeEverywhere, name: 'Pads with fades' })
  await audio('pad-dark', tracks.pads.id, { startSec: 8, duration: 5, color: '#1e3a8a', fades: fadeEverywhere, name: 'Fades dark navy' })

  const midi = (id: string, trackId: string, startSec: number, duration: number, notes: typeof denseNotes, name: string, color?: string) =>
    repository.createClip({ id, trackId, startSec, duration, name, color, midi: { wave: 'sine', notes } })

  await midi('midi-dense', tracks.dense.id, 1, 6, denseNotes, 'Dense MIDI')
  await midi('midi-dense-orange', tracks.dense.id, 8, 5, denseNotes, 'Dense orange', '#f2994a')
  await midi('midi-sparse-yellow', tracks.sparse.id, 1, 6, sparseNotes, 'Sparse light yellow', '#f6e05e')
  await midi('midi-sparse-purple', tracks.sparse.id, 8, 5, sparseNotes, 'Sparse purple', '#9b51e0')
  await audio('color-red', tracks.colors.id, { duration: 3, color: '#b91c1c', name: 'Dark red' })
  await audio('color-pink', tracks.colors.id, { startSec: 5, duration: 3, color: '#f9a8d4', name: 'Light pink' })
  await audio('color-grey', tracks.colors.id, { startSec: 9, duration: 3, color: '#6b7280', name: 'Mid grey' })
  await audio('muted-audio', tracks.muted.id, { duration: 5, fades: fadeEverywhere, name: 'Muted audio' })
  await midi('muted-midi', tracks.mutedMidi.id, 1, 5, sparseNotes, 'Muted MIDI')
  await midi('midi-one-note', tracks.single.id, 1, 6, oneNote, 'One note', '#f6e05e')
  await midi('midi-two-pitches', tracks.single.id, 8, 5, twoPitches, 'Two pitches', '#9b51e0')
  await audio('group-audio', groupChildren.audio.id, { duration: 4, color: '#f6e05e', name: 'Group audio' })
  await midi('group-midi', groupChildren.midi.id, 6, 4, sparseNotes, 'Group MIDI', '#9b51e0')
  await midi('narrow-1', tracks.narrow.id, 1, 0.04, sparseNotes, 'Tiny')
  await midi('narrow-2', tracks.narrow.id, 2, 0.25, sparseNotes, 'A very long clip name that cannot fit')
  await midi('narrow-3', tracks.narrow.id, 4, 0.7, sparseNotes, 'Short')

  history.replaceState(null, '', '?timeline&projectId=' + project.id)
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
  const ids = ['fades-green', 'fades-yellow', 'pad-both', 'pad-dark', 'midi-dense', 'midi-dense-orange', 'midi-sparse-yellow', 'midi-sparse-purple', 'color-red', 'color-pink', 'color-grey', 'muted-audio', 'muted-midi', 'narrow-1', 'narrow-2', 'narrow-3', 'midi-one-note', 'midi-two-pitches']
  await eventually(() => ids.every((id) => clipEl(id) !== null))
  await sleep(1200)

  const opaque = (id: string) => {
    const color = bodyColor(id)

    return !color.includes('/') && !color.startsWith('rgba') && color !== 'rgba(0, 0, 0, 0)' && !color.includes('transparent')
  }

  results['every-clip-body-is-opaque'] = ids.every(opaque)
  const header = (id: string) => getComputedStyle(clipEl(id)?.querySelector('[data-clip-title-bar]') ?? document.body).backgroundColor
  results['header-strip-differs-from-the-body'] = header('fades-green') !== bodyColor('fades-green') && !header('fades-green').includes('/')
  const shade = clipEl('fades-green')?.querySelector('[data-clip-fade-shade]')
  results['fade-shading-shows-without-hover'] = shade !== null && shade !== undefined && getComputedStyle(shade).opacity === '1'
  const overviewSegments = [...(groupLane(tracks.group.id)?.querySelectorAll<HTMLElement>('div.rounded-sm.border') ?? [])]
  results['group-overview-segments-are-opaque'] = overviewSegments.length === 2 && overviewSegments.every((segment) => getComputedStyle(segment).backgroundColor.startsWith('rgb('))
  results['muted-track-clip-is-washed-out'] = bodyColor('muted-audio') !== bodyColor('fades-green')

  const selectTarget = clipEl('midi-dense')?.getBoundingClientRect()

  if (selectTarget) {
    const x = selectTarget.left + 60
    const y = selectTarget.top + 8
    const el = document.elementFromPoint(x, y) ?? document.body
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }))
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }))
  }

  results['selected-clip-body-differs'] = await eventually(() => clipEl('midi-dense')?.getAttribute('aria-pressed') === 'true' && bodyColor('midi-dense') !== bodyColor('midi-dense-orange'))
  await sleep(300)

  // The close-up driver shows one clip at a time: mark it for the element screenshot.
  Object.assign(window, {
    __showFixtureSection: (id: string) => {
      document.querySelector('[data-gallery-shot]')?.removeAttribute('data-gallery-shot')
      // A collapsed group has no clip elements of its own: its overview lane is the section.
      ;(clipEl(id) ?? (id === 'group-overview' ? groupLane(tracks.group.id) : null))?.setAttribute('data-gallery-shot', '')
      requestAnimationFrame(() => Object.assign(window, { __browserFixtureShown: id }))
    },
  })
  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
