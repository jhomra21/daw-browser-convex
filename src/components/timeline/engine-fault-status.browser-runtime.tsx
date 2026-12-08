// Page side of the engine-fault-status E2E (driver: engine-fault-status.browser.test.ts). The real Timeline opens a local project of
// one audio clip in a page whose AudioWorkletNode is removed, so Play cannot start the portable engine: the fault the user used to meet
// as a blocking dialog.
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
import { saveLocalProjectState } from '~/lib/local-project-state'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { sineWav } from './engine-degrade-fixture'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const run = async () => {
  Reflect.deleteProperty(window, 'AudioWorkletNode')
  const project = await createLocalProject(`Engine fault status ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const audio = await repository.createTrack({ id: 'audio', name: 'Audio', kind: 'audio' })
  const asset = await createLocalAsset({ projectId: project.id, file: sineWav(220), metadata: { sourceKind: 'upload', durationSec: 1, sampleRate: 48_000, channelCount: 1 } })
  await repository.createClip({ id: 'clip', trackId: audio.id, startSec: 0, duration: 1, sourceKind: 'upload', sourceAssetKey: asset.id })
  await saveLocalProjectState(project.id, 'bpm', 120)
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
  await eventually(() => document.querySelector('[data-timeline-clip-id="clip"]') !== null)
  await sleep(300)
  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
