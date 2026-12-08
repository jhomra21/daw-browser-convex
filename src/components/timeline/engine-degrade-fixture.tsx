// Page side of the engine-degrade E2E (driver: engine-degrade.browser.test.ts). The real Timeline plays a local project of
// three audio clips through the portable worklet and WASM core: one plain, one whose stored length is longer than the file
// that decodes, and one three-channel file, which the engine does not play. The first two play; the third stays silent and
// is marked on the clip. A pass-through tap on the context's output measures what is rendered, per 128-frame block.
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const sampleRate = 48_000
const clipSec = 1

export const sineWav = (frequency: number, channels = 1) => {
  const frames = sampleRate * clipSec
  const bytes = new DataView(new ArrayBuffer(44 + frames * channels * 2))
  const text = (offset: number, value: string) => [...value].forEach((character, index) => bytes.setUint8(offset + index, character.charCodeAt(0)))

  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * channels * 2, true); text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, channels, true)
  bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * channels * 2, true); bytes.setUint16(32, channels * 2, true); bytes.setUint16(34, 16, true)
  text(36, 'data'); bytes.setUint32(40, frames * channels * 2, true)

  for (let index = 0; index < frames * channels; index += 1) {
    bytes.setInt16(44 + index * 2, Math.round(0.3 * 32767 * Math.sin(2 * Math.PI * frequency * Math.floor(index / channels) / sampleRate)), true)
  }

  return new File([bytes.buffer], `sine-${frequency}.wav`, { type: 'audio/wav' })
}

// A pass-through tap: the worklet posts the peak of each block it passes on, with the context time the block starts at.
const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.peaks = []; this.times = [] }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    let peak = 0
    for (let channel = 0; channel < output.length; channel++) {
      const samples = input[channel]
      if (!samples) continue
      output[channel].set(samples)
      for (let index = 0; index < samples.length; index++) peak = Math.max(peak, Math.abs(samples[index]))
    }
    this.peaks.push(peak); this.times.push(currentTime)
    if (this.peaks.length === 64) { this.port.postMessage({ peaks: this.peaks, times: this.times }); this.peaks = []; this.times = [] }
    return true
  }
}
registerProcessor('engine-degrade-tap', Tap)`

const installTap = async (context: AudioContext) => {
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'engine-degrade-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  const blocks: { time: number; peak: number }[] = []

  node.port.onmessage = (event: MessageEvent<{ peaks: number[]; times: number[] }>) => {
    event.data.peaks.forEach((peak, index) => blocks.push({ time: event.data.times[index] ?? 0, peak }))
  }

  node.connect(context.destination)
  // Everything the product connects to the output goes through the tap.
  Object.defineProperty(context, 'destination', { configurable: true, value: node })

  // The loudest block from `fromSec` to `toSec` after the first audible block.
  return (fromSec: number, toSec: number) => {
    const first = blocks.find((block) => block.peak > 0.05)

    if (!first) return 0

    return Math.max(0, ...blocks.flatMap((block) => block.time - first.time >= fromSec && block.time - first.time < toSec ? [block.peak] : []))
  }
}

export const runEngineDegradeFixture = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive', sampleRate })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })
  const loudest = await installTap(audioContext)

  const project = await createLocalProject(`Engine degrade ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const audio = await repository.createTrack({ id: 'audio', name: 'Audio', kind: 'audio' })
  const stored = { sourceKind: 'upload' as const, durationSec: clipSec, sampleRate, channelCount: 1 }

  // A clip row takes its source metadata from its asset row (local-timeline-repository), so the disagreement is stored there.
  const plain = await createLocalAsset({ projectId, file: sineWav(220), metadata: stored })
  // The file decodes to one second; the asset row says three.
  const longer = await createLocalAsset({ projectId, file: sineWav(440), metadata: { ...stored, durationSec: 3 } })
  // A three-channel file decodes and is stored as it is, and the engine plays only mono and stereo.
  const other = await createLocalAsset({ projectId, file: sineWav(660, 3), metadata: { ...stored, channelCount: 3 } })

  for (const [id, asset, startSec] of [['plain', plain, 0], ['longer', longer, 1.5], ['other', other, 3]] as const) {
    await repository.createClip({ id, trackId: audio.id, startSec, duration: clipSec, sourceKind: 'upload', sourceAssetKey: asset.id })
  }

  await saveLocalProjectState(projectId, 'bpm', 120)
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
  await eventually(() => ['plain', 'longer', 'other'].every((id) => document.querySelector(`[data-timeline-clip-id="${id}"]`) !== null))
  await sleep(300)
  Object.defineProperty(window, '__engineDegradeFixture', { value: { loudest } })
  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

export const startEngineDegradeFixture = () => {
  runEngineDegradeFixture().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
}
