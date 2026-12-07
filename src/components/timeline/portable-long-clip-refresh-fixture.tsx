// Page side of the long-clip refresh E2E (driver: portable-long-clip-refresh.browser.test.ts; its entries pass the asset's
// sample rate). The real Timeline plays a local project that holds one 45 s sine clip through the portable worklet and WASM core; a pass-through tap on the context's output
// measures what is rendered, per 128-frame block. The first 30 s window ends inside the clip, so the schedule refresh has to
// carry the clip on past it.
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

const clipSec = 45

const wavFile = (sampleRate: number) => {
  const frames = sampleRate * clipSec
  const bytes = new DataView(new ArrayBuffer(44 + frames * 2))
  const text = (offset: number, value: string) => [...value].forEach((character, index) => bytes.setUint8(offset + index, character.charCodeAt(0)))

  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true)
  bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true)
  text(36, 'data'); bytes.setUint32(40, frames * 2, true)

  for (let index = 0; index < frames; index += 1) bytes.setInt16(44 + index * 2, Math.round(0.3 * 32767 * Math.sin(2 * Math.PI * 220 * index / sampleRate)), true)

  return { file: new File([bytes.buffer], 'long-clip.wav', { type: 'audio/wav' }), sampleRate }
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
    if (this.peaks.length === 256) { this.port.postMessage({ peaks: this.peaks, times: this.times }); this.peaks = []; this.times = [] }
    return true
  }
}
registerProcessor('long-clip-tap', Tap)`

const installTap = async (context: AudioContext) => {
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'long-clip-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  const blocks: { time: number; peak: number }[] = []

  node.port.onmessage = (event: MessageEvent<{ peaks: number[]; times: number[] }>) => {
    event.data.peaks.forEach((peak, index) => blocks.push({ time: event.data.times[index] ?? 0, peak }))
  }

  node.connect(context.destination)
  // Everything the product connects to the output goes through the tap.
  Object.defineProperty(context, 'destination', { configurable: true, value: node })

  // Per second from the first audible block: the loudest block and how many blocks are silent.
  return () => {
    const first = blocks.find((block) => block.peak > 0.05)

    if (!first) return { firstAudibleSec: null, seconds: [] }
    const seconds: { loudest: number; silentBlocks: number }[] = []

    for (const block of blocks) {
      if (block.time < first.time) continue
      const second = Math.floor(block.time - first.time)
      const entry = seconds[second] ?? { loudest: 0, silentBlocks: 0 }
      seconds[second] = { loudest: Math.max(entry.loudest, block.peak), silentBlocks: entry.silentBlocks + (block.peak < 0.02 ? 1 : 0) }
    }

    return { firstAudibleSec: first.time, seconds: Array.from(seconds, (entry) => entry ?? { loudest: 0, silentBlocks: 0 }) }
  }
}

// The session runs at 48 kHz whatever the device does, so an asset at another rate is the mixed-rate path.
export const runLongClipFixture = async (assetSampleRate: number) => {
  const audioContext = new AudioContext({ latencyHint: 'interactive', sampleRate: 48_000 })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })
  const measure = await installTap(audioContext)

  const project = await createLocalProject(`Long clip ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const audio = await repository.createTrack({ id: 'audio', name: 'Audio', kind: 'audio' })
  const source = wavFile(assetSampleRate)
  const asset = await createLocalAsset({ projectId, file: source.file, metadata: { sourceKind: 'upload', durationSec: clipSec, sampleRate: source.sampleRate, channelCount: 1 } })

  await repository.createClip({
    id: 'long', trackId: audio.id, startSec: 0, duration: clipSec,
    sourceKind: 'upload', sourceAssetKey: asset.id, sourceDurationSec: clipSec, sourceSampleRate: source.sampleRate, sourceChannelCount: 1,
  })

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
  await eventually(() => document.querySelector('[data-timeline-clip-id="long"]') !== null)
  await sleep(300)
  Object.defineProperty(window, '__longClipFixture', { value: { measure } })
  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

export const startLongClipFixture = (assetSampleRate: number) => {
  runLongClipFixture(assetSampleRate).catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
}
