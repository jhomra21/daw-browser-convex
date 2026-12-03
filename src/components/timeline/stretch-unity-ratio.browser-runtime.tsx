// Page side of the unity-ratio Stretch E2E (driver: stretch-unity-ratio.browser.test.ts).
//
// The real Timeline plays a local project over the real portable controller, worklet and WASM core on a real AudioContext, with a tap on
// the context's destination that records the peak of every output block. One audio track holds three warped clips, a clip every 5 s,
// whose source tempo is the project tempo minus one, equal to it, and plus one.
//
// How Stretch at a matching tempo could fail, and the measurement that catches each
// - the page freezes while the clip is prepared                  -> the heartbeat gap stays under the budget
// - playback never starts (a rebuild before Play retired the session  -> the Pause button shows within the budget
//   and left the prepared-Stretch store unusable)
// - the clip is prepared but plays silence                       -> the tap hears sound while the playhead is inside each clip
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import type { JsonValue } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const sampleRate = 48_000
const clipSec = 4
const spacingSec = 5
const projectBpm = 120
const startBudgetMs = 15_000
const stallBudgetMs = 2_000

const tapModule = `
class Tap extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    let peak = 0
    for (let channel = 0; channel < input.length; channel++) {
      const samples = input[channel]
      for (let index = 0; index < samples.length; index++) peak = Math.max(peak, Math.abs(samples[index]))
      if (output[channel]) output[channel].set(samples)
    }
    this.port.postMessage(peak)
    return true
  }
}
registerProcessor('stretch-unity-tap', Tap)`

const wavFile = () => {
  const frames = clipSec * sampleRate
  const bytes = new DataView(new ArrayBuffer(44 + frames * 2))
  const text = (offset: number, value: string) => [...value].forEach((character, index) => bytes.setUint8(offset + index, character.charCodeAt(0)))

  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true)
  bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true)
  text(36, 'data'); bytes.setUint32(40, frames * 2, true)

  for (let index = 0; index < frames; index += 1) bytes.setInt16(44 + index * 2, Math.round(0.5 * 32767 * Math.sin(2 * Math.PI * 220 * index / sampleRate)), true)

  return new File([bytes.buffer], 'tone.wav', { type: 'audio/wav' })
}

const playButton = (label: 'Play' | 'Pause') => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
const playhead = () => Number(document.querySelector('[aria-label="Playhead position"]')?.getAttribute('aria-valuenow') ?? 0)

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const context = new AudioContext({ latencyHint: 'interactive' })
    let peak = 0
    await context.resume()
    const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

    try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

    const tap = new AudioWorkletNode(context, 'stretch-unity-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })

    tap.port.onmessage = (event: MessageEvent<number>) => { peak = Math.max(peak, event.data) }

    tap.connect(context.destination)
    Object.defineProperty(context, 'destination', { value: tap })
    Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function lent() { return context } })

    const project = await createLocalProject('Stretch unity ratio')
    const repository = createLocalTimelineRepository(project.id)
    const track = await repository.createTrack({ name: 'Audio', kind: 'audio' })
    const asset = await createLocalAsset({ projectId: project.id, file: wavFile(), metadata: { sourceKind: 'upload', durationSec: clipSec, sampleRate, channelCount: 1 } })
    const sourceBpms = [projectBpm - 1, projectBpm, projectBpm + 1]

    for (const [index, sourceBpm] of sourceBpms.entries()) {
      await repository.createClip({
        trackId: track.id, name: `Source ${sourceBpm}`, startSec: index * spacingSec, duration: clipSec, color: 'clip-audio',
        sourceAssetKey: asset.id, sourceKind: 'upload', sourceDurationSec: clipSec, sourceSampleRate: sampleRate, sourceChannelCount: 1,
        audioWarp: { enabled: true, mode: 'stretch', sourceBpm },
      })
    }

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

    for (let attempt = 0; attempt < 200 && playButton('Play') === null; attempt += 1) await sleep(50)
    await sleep(1_000)

    const heard = sourceBpms.map(() => false)
    let worstGapMs = 0
    let last = performance.now()
    const startedAt = performance.now()
    playButton('Play')?.click()

    // Test-only heartbeat: a frozen page shows up as one long gap between beats.
    while (playhead() < spacingSec * 2 + clipSec && performance.now() - startedAt < startBudgetMs + 20_000) {
      await sleep(25)
      const now = performance.now()
      worstGapMs = Math.max(worstGapMs, now - last)
      last = now
      const clipIndex = Math.floor(playhead() / spacingSec)

      if (peak > 1e-3 && clipIndex < heard.length && playhead() - clipIndex * spacingSec < clipSec - 0.2) heard[clipIndex] = true
      peak = 0

      if (playButton('Pause') === null && now - startedAt > startBudgetMs) break
    }

    results['playback-starts-within-the-budget'] = playButton('Pause') !== null
    results['the-page-never-stalls'] = worstGapMs < stallBudgetMs
    sourceBpms.forEach((sourceBpm, index) => { results[`audio-is-produced-at-source-bpm-${sourceBpm}`] = heard[index] })
    data.worstGapMs = worstGapMs
    data.heard = heard
    data.playheadSec = playhead()

    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
