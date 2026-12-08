// Page side of the clips-follow-tempo E2E (driver: tempo-follow.browser.test.ts). The real Timeline mounts over a local project that
// holds every kind of time position; the driver changes the tempo through the real control and reads the stored rows back.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { automationTargetKey, createAutomationTarget, type AutomationEnvelope } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalAsset } from '~/lib/local-assets'
import { convexApi, convexClient } from '~/lib/convex'
import { loadLocalAutomationEnvelopes, setLocalAutomationEnvelope } from '~/lib/local-automation'
import { createLocalProject } from '~/lib/local-project-db'
import { loadLocalProjectState, saveLocalProjectState } from '~/lib/local-project-state'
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

const wavFile = () => {
  const sampleRate = 48_000
  const durationSec = 6
  const frames = sampleRate * durationSec
  const bytes = new DataView(new ArrayBuffer(44 + frames * 2))
  const text = (offset: number, value: string) => [...value].forEach((character, index) => bytes.setUint8(offset + index, character.charCodeAt(0)))

  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true)
  bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true)
  text(36, 'data'); bytes.setUint32(40, frames * 2, true)

  for (let index = 0; index < frames; index += 1) bytes.setInt16(44 + index * 2, Math.round(0.3 * 32767 * Math.sin(2 * Math.PI * 220 * index / sampleRate)), true)

  return { file: new File([bytes.buffer], 'tempo-follow.wav', { type: 'audio/wav' }), sampleRate, durationSec }
}

const main = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive' })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })

  const project = await createLocalProject(`Tempo ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const instrument = await repository.createTrack({ id: 'instrument', name: 'Keys', kind: 'instrument' })
  const audio = await repository.createTrack({ id: 'audio', name: 'Audio', kind: 'audio' })
  const source = wavFile()
  const asset = await createLocalAsset({ projectId, file: source.file, metadata: { sourceKind: 'upload', durationSec: source.durationSec, sampleRate: source.sampleRate, channelCount: 1 } })

  // 120 BPM: 2 s is 4 beats, so 90 BPM lands every value on an exact multiple of a third of a second.
  await repository.createClip({
    id: 'midi', trackId: instrument.id, startSec: 3, duration: 2, leftPadSec: 0.5,
    midi: { wave: 'sine', notes: [{ id: 'n', beat: 0, length: 2, pitch: 60, velocity: 1 }] },
  })

  await repository.createClip({
    id: 'warped', trackId: audio.id, startSec: 6, duration: 4, leftPadSec: 1, bufferOffsetSec: 1.5,
    sourceKind: 'upload', sourceAssetKey: asset.id, sourceDurationSec: source.durationSec, sourceSampleRate: source.sampleRate, sourceChannelCount: 1,
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 },
  })

  await repository.createClip({
    id: 'repitched', trackId: audio.id, startSec: 14, duration: 2, leftPadSec: 1, bufferOffsetSec: 1,
    sourceKind: 'upload', sourceAssetKey: asset.id, sourceDurationSec: source.durationSec, sourceSampleRate: source.sampleRate, sourceChannelCount: 1,
    audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 100 },
  })

  await repository.createClip({
    id: 'unwarped', trackId: audio.id, startSec: 8, duration: 5, leftPadSec: 1, bufferOffsetSec: 2,
    sourceKind: 'upload', sourceAssetKey: asset.id, sourceDurationSec: source.durationSec, sourceSampleRate: source.sampleRate, sourceChannelCount: 1,
  })

  const target = createAutomationTarget({ kind: 'track', trackId: audio.id })

  const envelope: AutomationEnvelope = {
    id: 'automation', projectId, target, targetKey: automationTargetKey(target, 'volume'), parameterId: 'volume', enabled: true,
    points: [{ id: 'p1', timeSec: 2, value: 0.5, interpolation: 'linear' }, { id: 'p2', timeSec: 6, value: 1, interpolation: 'hold' }],
    updatedAt: 1,
  }

  await setLocalAutomationEnvelope(projectId, envelope)
  const control = createProjectControlClient({ projectId, convexClient, convexApi })
  await commitProjectAction(control, projectId, () => ({ kind: 'locator.add', locator: { id: 'verse', timeSec: 4, name: 'Verse' } }))
  await saveLocalProjectState(projectId, 'bpm', 120)
  await saveLocalProjectState(projectId, 'loop', { enabled: true, startSec: 6, endSec: 12 })

  history.replaceState(null, '', `?timeline&projectId=${projectId}`)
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
  await eventually(() => document.querySelector('[data-timeline-clip-id="midi"]') !== null)
  await sleep(300)

  Object.defineProperty(window, '__tempoFixture', {
    value: {
      // The stored rows, read the way a reload would: not from the timeline's own state.
      truth: async () => {
        const snapshot = await repository.loadSnapshot()
        const [automation] = await loadLocalAutomationEnvelopes(projectId)
        const controlSnapshot = await control.snapshotV2()

        return {
          bpm: await loadLocalProjectState<number>(projectId, 'bpm'),
          loop: await loadLocalProjectState<{ enabled: boolean; startSec: number; endSec: number }>(projectId, 'loop'),
          clips: Object.fromEntries(snapshot.clips.map(({ id, startSec, duration, leftPadSec, bufferOffsetSec }) => [id, { startSec, duration, leftPadSec: leftPadSec ?? 0, bufferOffsetSec: bufferOffsetSec ?? 0 }])),
          automation: automation?.points.map((point) => point.timeSec) ?? [],
          locators: controlSnapshot.locators.map(({ id, timeSec }) => ({ id, timeSec })),
        }
      },
    },
  })

  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
