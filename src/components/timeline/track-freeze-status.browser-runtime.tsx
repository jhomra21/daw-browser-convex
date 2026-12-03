// Page side of the frozen status E2E (driver: track-freeze-status.browser.test.ts). The real Timeline over a seeded local project.
//
// - a locked input changed after the freeze still reads "Frozen"                  -> "Frozen · needs refreeze" with its explanation, live
// - a clip edit after the freeze reads as stale, or as nothing                    -> "Frozen · 120 BPM · edited" with Live's caveat
// - a tempo change reads as stale                                                 -> not stale: "Frozen · 120 BPM" stays
// - a stale track offers no way to renew the freeze                               -> "Refreeze Track" in the track menu, and only on a frozen track
// - the badge overflows its header at a narrow track width                        -> it wraps inside the header box
// - a frozen track with no devices shows the lock over "No devices on this track" -> one message
// - a MIDI clip refused on a frozen track only logs a warning                     -> the refusal is shown to the user
import '~/index.css'
import { clipsFingerprint } from '@daw-browser/control-core'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createDefaultSynthParams, type JsonValue } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { setLocalEffect } from '~/lib/local-effects'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { clearLocalTrackFreeze, setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { readLocalFrozenTrack, readLocalTrackFingerprints } from '~/lib/freeze/read-local-frozen-tracks'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { rate, renderedBpm, bodySec, tailSec, clipStartSec, sleep, freezeWav, freezeOf } from '~/components/timeline/track-freeze-rig'

const names = () => [...document.querySelectorAll<HTMLElement>('[data-track-name]')]
const nameButton = (name: string) => names().find((candidate) => candidate.textContent === name)
const noticeOf = (name: string) => nameButton(name)?.parentElement?.querySelector('[role="status"][title]') ?? null
const label = (name: string) => noticeOf(name)?.textContent ?? ''
const title = (name: string) => noticeOf(name)?.getAttribute('title') ?? ''

// Resolves with the milliseconds it took for the condition to hold, or null when it did not within the limit.
const within = async (condition: () => boolean, limitMs = 10_000) => {
  const started = performance.now()

  while (!condition() && performance.now() - started < limitMs) await sleep(25)

  return condition() ? Math.round(performance.now() - started) : null
}

const openMenu = async (name: string) => {
  const row = nameButton(name)?.closest('.track-row-divider')

  row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 90 }))
  await within(() => document.querySelector('[role="menu"]') !== null, 3_000)
}

const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim() ?? '')

const closeMenu = async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(300)
}

// The refusal reaches the user as an app message; no other text on the page starts this way.
const refusalShown = () => [...document.querySelectorAll('*')].some((element) => element.children.length === 0 && element.textContent?.startsWith('This track is frozen.') === true)

const addMidiClipFromLane = async (trackId: string) => {
  document.querySelector(`[data-timeline-track-lane="${trackId}"]`)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 120 }))
  await within(() => document.querySelector('[role="menu"]') !== null, 3_000)
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((candidate) => candidate.textContent?.includes('Add MIDI clip'))

  for (const type of ['pointerdown', 'pointerup', 'click']) item?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }))

  return await within(() => refusalShown(), 4_000)
}

const dismissMessage = async () => {
  [...document.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent?.trim() === 'OK')?.click()
  await sleep(400)
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Frozen status')
    const repository = createLocalTimelineRepository(project.id)
    const midi = { wave: 'sine' as const, notes: [] }

    // A freeze carries the fingerprints of what the track is when it is made, as the committed freeze does.
    const freeze = async (trackId: string, historyRef: string) => {
      const asset = await createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
      const track = await readLocalFrozenTrack(project.id, trackId)
      const fingerprints = await readLocalTrackFingerprints(project.id, trackId)

      if (!track || !fingerprints) throw new Error('The track was not stored.')

      return { ...freezeOf(trackId, asset.id, renderedBpm, bodySec, tailSec, historyRef), lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: clipsFingerprint(track.clips) }
    }

    const frozenTrack = async (name: string) => {
      const track = await repository.createTrack({ name, kind: 'instrument' })
      const clip = await repository.createClip({ trackId: track.id, startSec: clipStartSec, duration: bodySec, name, midi })
      const record = await freeze(track.id, clip.historyRef)
      await setLocalTrackFreeze(project.id, record)

      return { track, clip, record }
    }

    await frozenTrack('Fresh')
    const edited = await frozenTrack('Edited')
    const stale = await frozenTrack('Stale')
    const bare = await frozenTrack('Bare')
    const plain = await repository.createTrack({ name: 'Plain', kind: 'audio' })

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
    await within(() => nameButton('Plain') !== undefined && label('Fresh') !== '', 20_000)

    const initial = { fresh: label('Fresh'), edited: label('Edited'), stale: label('Stale'), plainHasBadge: noticeOf('Plain') !== null }
    results['every-frozen-track-starts-as-plain-frozen'] = [initial.fresh, initial.edited, initial.stale].every((text) => text === 'Frozen · 120 BPM') && !initial.plainHasBadge

    // A locked input changes behind the guard (an older app or a collaborator): the record leaves while the write lands.
    await clearLocalTrackFreeze(project.id, stale.track.id)
    await setLocalEffect(project.id, stale.track.id, 'instrument', { kind: 'synth', instanceId: `synth:${stale.track.id}`, params: createDefaultSynthParams() })
    await setLocalTrackFreeze(project.id, stale.record)
    const staleAfterMs = await within(() => label('Stale').includes('needs refreeze'))

    // A clip edit after the freeze.
    await repository.moveClips([{ clipId: edited.clip.id, trackId: edited.track.id, startSec: clipStartSec + 1 }])
    const editedAfterMs = await within(() => label('Edited').includes('edited'))

    results['a-changed-locked-input-reads-needs-refreeze-live'] = label('Stale') === 'Frozen · needs refreeze' && staleAfterMs !== null && title('Stale').includes('Refreeze Track')
    results['a-clip-edit-reads-edited-with-the-live-caveat'] = label('Edited') === 'Frozen · 120 BPM · edited' && title('Edited').includes('Time-based effects were not recalculated')
    results['an-untouched-freeze-is-not-stale-or-edited'] = label('Fresh') === 'Frozen · 120 BPM'

    await openMenu('Stale')
    const staleMenu = menuItems()
    await closeMenu()
    await openMenu('Plain')
    const plainMenu = menuItems()
    await closeMenu()
    results['refreeze-is-offered-on-a-frozen-track-only'] = staleMenu.includes('Refreeze Track') && !plainMenu.includes('Refreeze Track')

    const row = nameButton('Stale')?.closest('.track-row-divider')
    const notice = noticeOf('Stale')
    const fits = row && notice ? notice.getBoundingClientRect().right <= row.getBoundingClientRect().right : false
    results['the-badge-fits-inside-the-track-header'] = fits && notice instanceof HTMLElement && notice.scrollWidth <= notice.clientWidth

    nameButton('Bare')?.click()
    await within(() => document.querySelector('[data-frozen-device-lock]') !== null, 5_000)
    const lock = document.querySelector('[data-frozen-device-lock]')
    const lockText = lock?.textContent ?? ''
    const emptyMessages = [...document.querySelectorAll('*')].filter((element) => element.children.length === 0 && element.textContent?.includes('No devices on this track') && element.getClientRects().length > 0).length
    results['a-frozen-track-without-devices-shows-one-message'] = lock !== null && lockText.length > 0 && emptyMessages === 0

    const refusalAfterMs = await addMidiClipFromLane(bare.track.id)
    results['a-refused-midi-clip-shows-the-refusal'] = refusalAfterMs !== null
    await dismissMessage()

    data.recordedAt = new Date().toISOString()
    data.initial = initial
    data.liveUpdates = { staleLabel: label('Stale'), staleTitle: title('Stale'), staleAfterMs, editedLabel: label('Edited'), editedTitle: title('Edited'), editedAfterMs }
    data.menus = { frozen: staleMenu, unfrozen: plainMenu }
    data.narrow = { badgeRight: notice?.getBoundingClientRect().right ?? null, headerRight: row?.getBoundingClientRect().right ?? null, scrollWidth: notice instanceof HTMLElement ? notice.scrollWidth : null, clientWidth: notice instanceof HTMLElement ? notice.clientWidth : null }
    data.emptyPanel = { lockText, noDevicesMessagesVisible: emptyMessages }
    data.refusal = { shownAfterMs: refusalAfterMs, message: [...document.querySelectorAll('*')].flatMap((element) => element.children.length === 0 && element.textContent?.startsWith('This track is frozen.') ? [element.textContent] : []) }
    data.plainTrackId = plain.id

    Object.assign(window, {
      __showFixtureSection: async (section: string) => {
        if (section === 'refreeze-menu') await openMenu('Stale')

        if (section === 'refusal-message') {
          await closeMenu()
          await dismissMessage()
          await addMidiClipFromLane(bare.track.id)
        }

        window.scrollTo(0, 0)
        Object.assign(window, { __browserFixtureShown: section })
      },
    })
    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
