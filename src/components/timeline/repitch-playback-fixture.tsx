// Page side of the Re-Pitch playback E2E (driver: repitch-playback.browser.test.ts). The real Timeline plays a local project that
// holds one Re-Pitch clip through the portable worklet and WASM core: a 4 s asset with a single-sample click at known source
// frames, warped from 60 BPM to the project's 120 BPM, so the clip reads the asset at twice its speed. A pass-through tap on the
// context's output records the exact output frame of every click.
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
const assetSec = 4

// Source frames of the clicks; at twice the speed they are heard at half these output frames after the clip starts.
const clickSourceFrames = [24_000, 100_000, 191_000]

const wavFile = () => {
  const frames = sampleRate * assetSec
  const bytes = new DataView(new ArrayBuffer(44 + frames * 2))
  const text = (offset: number, value: string) => [...value].forEach((character, index) => bytes.setUint8(offset + index, character.charCodeAt(0)))

  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 2, true); text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true)
  bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true)
  text(36, 'data'); bytes.setUint32(40, frames * 2, true)

  for (const frame of clickSourceFrames) bytes.setInt16(44 + frame * 2, 29_490, true)

  return new File([bytes.buffer], 'repitch-clicks.wav', { type: 'audio/wav' })
}

// A pass-through tap: the worklet posts the context frame of the first sample of every click it passes on.
const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.armed = true }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    const clicks = []
    for (let channel = 0; channel < output.length; channel++) {
      const samples = input[channel]
      if (!samples) continue
      output[channel].set(samples)
      if (channel !== 0) continue
      for (let index = 0; index < samples.length; index++) {
        const loud = Math.abs(samples[index]) > 0.3
        if (loud && this.armed) clicks.push(currentFrame + index)
        this.armed = !loud
      }
    }
    if (clicks.length) this.port.postMessage(clicks)
    return true
  }
}
registerProcessor('repitch-click-tap', Tap)`

const installTap = async (context: AudioContext) => {
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'repitch-click-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  const clicks: number[] = []

  node.port.onmessage = (event: MessageEvent<number[]>) => { clicks.push(...event.data) }

  node.connect(context.destination)

  // Everything the product connects to the output goes through the tap.
  Object.defineProperty(context, 'destination', { configurable: true, value: node })

  return () => [...clicks]
}

const runRepitchFixture = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive', sampleRate })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })
  const clicks = await installTap(audioContext)

  const project = await createLocalProject(`Re-Pitch ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const audio = await repository.createTrack({ id: 'audio', name: 'Audio', kind: 'audio' })
  const asset = await createLocalAsset({ projectId, file: wavFile(), metadata: { sourceKind: 'upload', durationSec: assetSec, sampleRate, channelCount: 1 } })

  // 120 BPM over a 60 BPM source: 2 s on the timeline play the whole 4 s asset.
  await repository.createClip({
    id: 'repitch', trackId: audio.id, startSec: 0, duration: 2,
    sourceKind: 'upload', sourceAssetKey: asset.id, sourceDurationSec: assetSec, sourceSampleRate: sampleRate, sourceChannelCount: 1,
    audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 60 },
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
  await eventually(() => document.querySelector('[data-timeline-clip-id="repitch"]') !== null)
  await sleep(300)
  Object.defineProperty(window, '__repitchFixture', { value: { clicks } })
  Object.defineProperty(window, '__browserFixtureReady', { value: true })
}

export const startRepitchFixture = () => {
  runRepitchFixture().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
}
