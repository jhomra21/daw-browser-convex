import '~/index.css'
import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import type { Track } from '@daw-browser/timeline-core/types'
import Timeline from '~/components/Timeline'
import { DEFAULT_TIME_SIGNATURE } from '~/lib/musical-time-format'
import { createPlaybackSnapshotCompiler } from '~/components/timeline/create-playback-snapshot-compiler'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createLocalExternalProcessorCache, setLocalExternalProcessor } from '~/lib/external-plugins'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const tooltip = 'This track uses VST3 plug-ins, which run only in the desktop app. It is silent in the browser.'
const groupTooltip = 'This track plays into a group that uses VST3 plug-ins, which run only in the desktop app. It is silent in the browser.'

const addVst3 = (projectId: string, trackId: string, role: 'effect' | 'instrument', bypassed = false) => setLocalExternalProcessor(projectId, {
  instanceId: crypto.randomUUID(),
  targetId: trackId,
  index: 0,
  manifest: {
    identity: { format: 'vst3', classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64', binaryFingerprint: 'a'.repeat(64) },
    role,
    audioInputs: role === 'effect' ? [{ name: 'Input', channels: 2, enabled: true }] : [],
    audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [],
    parameters: [],
    latencyFrames: 0,
    tailFrames: 0,
    supportsBypass: true,
    supportsEditor: false,
    supportsState: false,
  },
  parameterOverrides: {},
  latencyFrames: 0,
  tailFrames: 0,
  bypassed,
  health: { state: 'ready', updatedAt: 1 },
  updatedAt: 1,
})

// The track header of each named track: its label text and tooltip, and whether the row is dimmed.
const headers = () => Object.fromEntries([...document.querySelectorAll('[data-track-name]')].map((name) => {
  const cell = name.parentElement
  const notice = cell?.querySelector('[role="status"][title]')
  const row = name.closest('.track-row-divider')

  return [name.textContent ?? '', {
    label: notice?.textContent ?? '',
    title: notice?.getAttribute('title') ?? '',
    dimmed: row instanceof HTMLElement && getComputedStyle(row).opacity !== '1',
  }]
}))

const until = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50))

  if (!condition()) throw new Error('The track headers did not settle.')
}

const run = async () => {
  const project = await createLocalProject('Browser VST3 disabled')
  const repository = createLocalTimelineRepository(project.id)
  const plain = await repository.createTrack({ name: 'Plain', kind: 'audio' })
  const effect = await repository.createTrack({ name: 'Fx', kind: 'audio' })
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const bypassed = await repository.createTrack({ name: 'Bypassed', kind: 'audio' })
  const bus = await repository.createTrack({ name: 'Bus', kind: 'audio', channelRole: 'group' })
  const child = await repository.createTrack({ name: 'Child', kind: 'audio', groupId: bus.id, outputTargetId: bus.id })
  await addVst3(project.id, effect.id, 'effect')
  await addVst3(project.id, keys.id, 'instrument')
  await addVst3(project.id, bypassed.id, 'effect', true)
  await addVst3(project.id, bus.id, 'effect')
  const trackRows = async () => JSON.stringify((await (await openLocalProjectDb(project.id)).getAllFromIndex('entities', 'by-kind', 'track')).map((row) => row.value))
  const rowsBefore = await trackRows()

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
  await until(() => 'Child' in headers())

  const initial = headers()

  const tracks: Track[] = [plain, effect, keys, bypassed, bus, child].map((row) => ({
    id: row.id, name: row.name, volume: 1, clips: [], kind: row.kind, channelRole: row.channelRole, groupId: row.groupId, outputTargetId: row.outputTargetId,
  }))

  const [volume] = createSignal(1)

  const compiledIds = async (browserSession: boolean) => {
    const compile = createPlaybackSnapshotCompiler({
      projectId: () => project.id,
      userId: () => '',
      fullView: { data: undefined },
      renderTracks: () => tracks,
      bpm: () => 120,
      timeSignature: () => DEFAULT_TIME_SIGNATURE,
      sidechainRoutes: () => [],
      masterVolume: { volume },
      effectsExportSnapshot: () => undefined,
      processorEdits: { sequence: () => 0 },
      localExternalProcessors: createLocalExternalProcessorCache(),
      browserSession,
      playbackRevision: () => 1,
      heldValues: () => new Map(),
    })

    const result = await compile({ state: 'stopped', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 }, undefined, () => [])

    if (!result.supported) throw new Error(result.reasons.join('; '))

    return result.snapshot.tracks.map((track) => track.name).sort()
  }

  const browserCompiled = await compiledIds(true)
  const desktopCompiled = await compiledIds(false)

  // A live edit: a VST3 inserted while the session is open.
  await addVst3(project.id, plain.id, 'effect')
  await until(() => headers().Plain?.label === 'Desktop only')
  const afterInsert = headers()
  const browserCompiledAfterInsert = await compiledIds(true)

  const scenarios = {
    'a-vst3-effect-track-says-desktop-only-with-the-tooltip': initial.Fx?.label === 'Desktop only' && initial.Fx.title === tooltip,
    'a-vst3-instrument-track-says-desktop-only-with-the-tooltip': initial.Keys?.label === 'Desktop only' && initial.Keys.title === tooltip,
    'a-group-with-a-vst3-says-desktop-only': initial.Bus?.label === 'Desktop only',
    'the-disabled-headers-are-dimmed': !!initial.Fx?.dimmed && !!initial.Keys?.dimmed && !!initial.Bus?.dimmed,
    'a-plain-track-has-no-label-and-is-not-dimmed': initial.Plain?.label === '' && !initial.Plain.dimmed,
    'a-bypassed-vst3-does-not-disable-its-track': initial.Bypassed?.label === '' && !initial.Bypassed.dimmed,
    'a-track-routed-into-a-disabled-group-says-why-and-is-dimmed': initial.Child?.label === 'Desktop only' && initial.Child.title === groupTooltip && !!initial.Child.dimmed,
    'the-browser-compile-leaves-out-the-vst3-tracks-and-what-routes-through-them': JSON.stringify(browserCompiled) === JSON.stringify(['Bypassed', 'Plain']),
    'the-desktop-compile-keeps-every-track': desktopCompiled.length === 6,
    'inserting-a-vst3-live-disables-the-track-in-the-header': afterInsert.Plain?.label === 'Desktop only' && !!afterInsert.Plain.dimmed,
    'inserting-a-vst3-live-leaves-the-track-out-of-the-next-compile': JSON.stringify(browserCompiledAfterInsert) === JSON.stringify(['Bypassed']),
    'the-track-rows-are-not-written': await trackRows() === rowsBefore,
  }

  Object.defineProperty(window, '__showFixtureSection', { value: (name: string) => Object.defineProperty(window, '__browserFixtureShown', { value: name, configurable: true }) })
  Object.defineProperty(window, '__browserFixtureResults', { value: scenarios })
}

void run()
