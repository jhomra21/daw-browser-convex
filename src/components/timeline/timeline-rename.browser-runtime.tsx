// Page side of the Rename E2E (driver: timeline-rename.browser.test.ts). The real Timeline mounts over a local project; the driver
// presses real keys and clicks, and reads the stored names from the project's control snapshot, never from the editing code.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const midi = { wave: 'sine' as const, notes: [{ id: 'n', beat: 0, length: 2, pitch: 60, velocity: 1 }] }

// Every key the page received. The timeline consumes a key in window capture, so the events are kept and read later, once prevented.
const keydowns: KeyboardEvent[] = []

window.addEventListener('keydown', (event) => { keydowns.push(event) }, true)

const main = async () => {
  const project = await createLocalProject(`Rename ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const drums = await repository.createTrack({ name: 'Drums', kind: 'instrument' })
  const intro = await repository.createClip({ trackId: keys.id, startSec: 0.5, duration: 2, name: 'Intro', midi })
  const verse = await repository.createClip({ trackId: keys.id, startSec: 3, duration: 2, name: 'Verse', midi })
  // Edge clips: one too short to hold a name, and one far outside the first screen.
  const blip = await repository.createClip({ trackId: drums.id, startSec: 1, duration: 0.04, name: 'Blip', midi })
  const coda = await repository.createClip({ trackId: keys.id, startSec: 200, duration: 2, name: 'Coda', midi })
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  await commitProjectAction(control, project.id, () => ({ kind: 'locator.add', locator: { id: 'locator-drop', timeSec: 6, name: 'Drop' } }))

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
  await eventually(() => [intro.id, verse.id].every((id) => document.querySelector(`[data-timeline-clip-id="${id}"]`) !== null) && document.querySelector('[data-locator-id="locator-drop"]') !== null)
  await sleep(300)

  Object.defineProperty(window, '__renameFixture', {
    value: {
      ids: { keys: keys.id, drums: drums.id, intro: intro.id, verse: verse.id, blip: blip.id, coda: coda.id },
      keydowns: () => keydowns.map((event) => ({ key: event.key, ctrlKey: event.ctrlKey, defaultPrevented: event.defaultPrevented })),
      truth: async () => {
        const snapshot = await control.snapshotV2()

        const namesOf = (ids: string[]) => snapshot.clips.filter((clip) => ids.includes(clip.id)).map((clip) => clip.name).sort()

        return {
          tracks: [keys.id, drums.id].map((id) => snapshot.tracks.find((track) => track.id === id)?.name ?? ''),
          clips: namesOf([intro.id, verse.id]),
          edgeClips: namesOf([blip.id, coda.id]),
          locators: snapshot.locators.map((locator) => locator.name ?? ''),
        }
      },
    },
  })

  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
