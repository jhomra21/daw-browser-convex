// Page side of small-window-layout.browser.test.ts. The real Timeline opens a cloud project with seven tracks; the driver
// resizes the window, calls window.__mountLayout(label) and the fixture measures bounding boxes: an overlap is a failure.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const projectId = 'layoutprobe1'
const results: Record<string, boolean> = {}
const measurements: Record<string, number> = {}
let dispose: (() => void) | undefined

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

const transportRow = () => {
  for (let element = document.querySelector('button[aria-label="Play"], button[aria-label="Pause"]'); element; element = element.parentElement) {
    if (element.classList.contains('grid-cols-[1fr_auto_1fr]')) return element
  }

  return null
}

const bottomPanel = () => document.querySelector('div.fixed.bottom-0.left-0.right-0.border-t')

const chatPanel = () => [...document.querySelectorAll('div.fixed')].find((element) => element.querySelector('textarea') !== null && element.textContent?.includes('Room Chat')) ?? null

const centerIsInside = (button: Element | null) => {
  const box = button?.getBoundingClientRect()

  return box !== undefined && button !== null && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
}

const track = (id: string, index: number) => ({ _id: id, _creationTime: 1, projectId, index, name: 'Track ' + (index + 1), kind: 'audio', volume: 0.8, pan: 0, muted: false, soloed: false, lockedBy: null, channelRole: 'track', sends: [] })

const view = {
  project: { projectId, name: 'Layout probe', revision: 1, tempoBpm: 120, timeSignatureNumerator: 4, timeSignatureDenominator: 4, loopEnabled: false, loopStartSec: 0, loopEndSec: 0, updatedAt: 1 },
  tracks: Array.from({ length: 7 }, (_, index) => track('track' + index, index)),
  clips: [],
  mixerSettings: { masterVolume: 1 }, automationEnvelopes: [], effects: [], sidechainRoutes: [], midiMappings: [], trackFreezes: [],
}

Object.defineProperty(window, '__convexFixture', { value: {
  'timeline:fullViewAuthed': () => view,
  'timeline:fullView': () => view,
  'projectAccess:roleForUser': () => 'owner',
  'effects:listByRoom': () => [],
  'ownerships:listOwnedTrackIds': () => [],
  'ownerships:listOwnedClipIds': () => [],
} })

const mount = () => {
  dispose?.()
  document.body.replaceChildren()
  localStorage.clear()
  history.replaceState(null, '', '?timeline&projectId=' + projectId)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], { user: { id: 'user-1' }, session: {} })

  const route = createRootRoute({
    component: () => <QueryClientProvider client={client}>
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            <main class="h-screen w-screen overflow-hidden">
              <Timeline bootstrapIfEmpty={false} dashboardEnabled={false} dashboardView={() => null} setDashboardParam={() => {}} />
            </main>
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    </QueryClientProvider>,
  })

  dispose = render(() => <RouterProvider router={createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })} />, document.body)
}

const measure = (label: string, minimumTracks: number) => {
  const transport = transportRow()?.getBoundingClientRect()
  const panel = bottomPanel()?.getBoundingClientRect()
  const chat = chatPanel()?.getBoundingClientRect()
  const chatButton = document.querySelector('button[aria-label="Toggle Room Chat"]')?.getBoundingClientRect()
  const assetList = document.querySelector('[data-timeline-left-browser] > div.overflow-y-auto')?.getBoundingClientRect()

  if (!transport || !panel || !chat || !chatButton || !assetList) throw new Error(label + ': a measured element is missing')

  const visibleTracks = [...document.querySelectorAll('[data-track-name]')].filter((element) => {
    const box = element.getBoundingClientRect()

    return box.top >= transport.bottom && box.bottom <= panel.top
  }).length

  Object.assign(measurements, {
    [label + ' chat top']: chat.top, [label + ' chat bottom']: chat.bottom, [label + ' chat right']: chat.right, [label + ' transport bottom']: transport.bottom,
    [label + ' panel top']: panel.top, [label + ' panel height']: panel.height, [label + ' visible tracks']: visibleTracks,
    [label + ' asset list bottom']: assetList.bottom, [label + ' chat button top']: chatButton.top,
  })

  results[label + ': the chat panel does not overlap the transport row'] = !intersects(chat, transport) && chat.top >= transport.bottom - 0.5
  results[label + ': Play stays clickable with the chat open'] = centerIsInside(document.querySelector('button[aria-label="Play"], button[aria-label="Pause"]'))
  results[label + ': the chat panel stays inside the window'] = chat.left >= 0 && chat.top >= 0 && chat.right <= window.innerWidth + 0.5 && chat.bottom <= window.innerHeight + 0.5
  results[label + ': the chat panel is tall enough to type in'] = chat.height >= 200
  results[label + ': the chat panel does not cover the bottom panel'] = chat.bottom <= panel.top + 0.5
  results[label + ': the bottom panel takes at most half the window'] = panel.height <= window.innerHeight * 0.5
  results[label + ': the bottom panel leaves the tracks visible'] = visibleTracks >= minimumTracks
  results[label + ': the asset list ends above the Room Chat button'] = assetList.bottom <= chatButton.top + 0.5 || assetList.right <= chatButton.left || assetList.left >= chatButton.right
  results[label + ': the bottom panel keeps its resize handle'] = document.querySelector('button[aria-label="Resize effects panel"]') !== null
}

Object.defineProperty(window, '__mountLayout', { value: async (label: string, minimumTracks: number) => {
  mount()
  await eventually(() => document.querySelector('[data-track-name]') !== null && document.querySelector('button[aria-label="Toggle Room Chat"]') !== null)
  await sleep(500)
  document.querySelector<HTMLElement>('button[aria-label="Toggle Room Chat"]')?.click()
  await eventually(() => chatPanel() !== null)
  await sleep(300)
  measure(label, minimumTracks)
  Object.defineProperty(window, '__browserFixtureData', { configurable: true, value: measurements })
  Object.defineProperty(window, '__browserFixtureMeasured', { configurable: true, value: label })
} })

Object.defineProperty(window, '__browserFixtureResults', { value: results })

Object.assign(window, { __browserFixtureReady: true })
