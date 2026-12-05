// Page side of cloud-sample-requests.browser.test.ts. The real Timeline opens a cloud project whose clips share two sample URLs,
// and a Range-aware fetch counts how often each URL is requested and how many body bytes the browser pulls.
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
const rate = 44100
const seconds = 10
const projectId = 'cloudprobe1'
const assetKey = 'asset-probe'

const urls = {
  asset: '/api/samples/' + projectId + '/' + assetKey,
  builtIn: '/api/default-sample?key=default%2Fprobe.wav',
  unusedBuiltIn: '/api/default-sample?key=default%2Funused.wav',
}

const wav = () => {
  const frames = rate * seconds
  const bytes = new Uint8Array(44 + frames * 4)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + frames * 4, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, rate, true)
  view.setUint32(28, rate * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, frames * 4, true)

  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.round(Math.sin(frame / 20) * 8000)
    view.setInt16(44 + frame * 4, sample, true)
    view.setInt16(46 + frame * 4, sample, true)
  }

  return bytes
}

const body = wav()
const chunkBytes = 64 * 1024
const stats = new Map<string, { requests: number; fullRequests: number; bytes: number }>()
const realFetch = window.fetch.bind(window)

// The trailing '?' keeps /api/default-samples (the sample list) out of the /api/default-sample?key=... match.
const sampleKey = (url: string) => Object.entries(urls).find(([, value]) => url.includes(value.split('?')[0] + (value.includes('?') ? '?' : '')))?.[0]

window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input)

  if (url.includes('/api/default-samples')) {
    return Response.json({ samples: [
      { key: 'default/probe.wav', assetKey: 'asset:default:default/probe.wav', sourceKind: 'url', name: 'probe.wav', url: urls.builtIn },
      { key: 'default/unused.wav', assetKey: 'asset:default:default/unused.wav', sourceKind: 'url', name: 'unused.wav', url: urls.unusedBuiltIn },
    ] })
  }

  const key = sampleKey(url)

  if (!key) return realFetch(input, init)
  const stat = stats.get(key) ?? { requests: 0, fullRequests: 0, bytes: 0 }
  stats.set(key, stat)
  stat.requests += 1
  const range = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('range')
  const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null
  const start = match ? Number(match[1]) : 0
  const end = match?.[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1

  if (start === 0 && end === body.length - 1) stat.fullRequests += 1
  let position = start

  // Bytes count when the consumer pulls them, so a request that is aborted early only costs what it read.
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (position > end) return controller.close()
      const next = Math.min(position + chunkBytes, end + 1)
      controller.enqueue(body.slice(position, next))
      stat.bytes += next - position
      position = next
    },
  })

  const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) }

  return match
    ? new Response(stream, { status: 206, headers: { ...headers, 'content-range': 'bytes ' + start + '-' + end + '/' + body.length } })
    : new Response(stream, { status: 200, headers })
}, { preconnect: realFetch.preconnect })

const playLabel = () => document.querySelector('button[aria-label="Play"], button[aria-label="Pause"]')?.getAttribute('aria-label')
const playhead = () => Number(document.querySelector('[aria-label="Playhead position"]')?.getAttribute('aria-valuenow') ?? 0)

const clip = (id: string, trackId: string, startSec: number, sample: { sourceAssetKey?: string; sampleUrl?: string }) => ({
  _id: id, _creationTime: 1, projectId, trackId, startSec, duration: 2, name: id,
  sourceKind: 'url', sourceDurationSec: seconds, sourceSampleRate: rate, sourceChannelCount: 2, ...sample,
})

const main = async () => {
  const context = new AudioContext({ latencyHint: 'interactive' })
  await context.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function lent() { return context } })
  const user = { id: 'user-1' }

  const track = (id: string, index: number) => ({ _id: id, _creationTime: 1, projectId, index, name: 'Track ' + (index + 1), kind: 'audio', volume: 0.8, pan: 0, muted: false, soloed: false, lockedBy: null, channelRole: 'track', sends: [] })

  const view = {
    project: { projectId, name: 'Reopened', revision: 1, tempoBpm: 120, timeSignatureNumerator: 4, timeSignatureDenominator: 4, loopEnabled: false, loopStartSec: 0, loopEndSec: 0, updatedAt: 1 },
    tracks: [track('track1', 0), track('track2', 1)],
    clips: [
      clip('a1', 'track1', 0, { sourceAssetKey: assetKey }),
      clip('a2', 'track1', 2, { sourceAssetKey: assetKey }),
      clip('a3', 'track1', 4, { sourceAssetKey: assetKey }),
      clip('b1', 'track2', 0, { sourceAssetKey: 'asset:default:default/probe.wav', sampleUrl: urls.builtIn }),
      clip('b2', 'track2', 2, { sourceAssetKey: 'asset:default:default/probe.wav', sampleUrl: urls.builtIn }),
      clip('b3', 'track2', 4, { sourceAssetKey: 'asset:default:default/probe.wav', sampleUrl: urls.builtIn }),
    ],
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

  history.replaceState(null, '', '?timeline&projectId=' + projectId)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], { user, session: {} })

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

  for (let attempt = 0; attempt < 200 && document.querySelector('[data-track-name]') === null; attempt++) await sleep(25)
  await sleep(3000)
  const snapshot = () => Object.fromEntries(stats)
  const afterOpen = snapshot()
  const clickedAt = performance.now()
  document.querySelector<HTMLElement>('button[aria-label="Play"]')?.click()
  let startMs: number | null = null

  for (let attempt = 0; attempt < 1200 && startMs === null; attempt++) {
    await sleep(25)

    if (playhead() > 0) startMs = Math.round(performance.now() - clickedAt)
  }

  await sleep(2000)
  const afterPlay = snapshot()

  const fullDownloads = (counts: ReturnType<typeof snapshot>) => Object.values(counts).reduce((sum, stat) => sum + stat.fullRequests, 0)
  const requests = (counts: ReturnType<typeof snapshot>) => Object.values(counts).reduce((sum, stat) => sum + stat.requests, 0)

  Object.defineProperty(window, '__browserFixtureData', { value: { fileBytes: body.length, afterOpen, afterPlay, startMs } })
  Object.defineProperty(window, '__browserFixtureResults', { value: {
    'unused default samples are not requested on project open': (afterOpen.unusedBuiltIn?.requests ?? 0) === 0,
    'a default sample used by clips is downloaded once': (afterPlay.builtIn?.requests ?? 0) === 1,
    'each sample url is requested once': Object.keys(urls).every((key) => (afterPlay[key]?.requests ?? 0) <= 1) && requests(afterPlay) > 0,
    'each sample url is downloaded in full at most once': fullDownloads(afterPlay) <= Object.keys(urls).length,
    'transport moves after play': startMs !== null && playLabel() === 'Pause',
  } })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
