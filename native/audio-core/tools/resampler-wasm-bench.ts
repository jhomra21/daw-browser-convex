// The CPU cost of the sample-source resampler in the built Wasm core, the browser counterpart of the "bench" group of
// native/audio-core/tests/resampler_test.cpp: N stereo voices for 10 s of output at 48 kHz in 128-frame blocks, through the
// v2 worklet host, best of 3 per case. Not a test (it is not a *.test.ts file, so no test run picks it up).
// Usage: bun native/audio-core/tools/resampler-wasm-bench.ts [--voices 32,64] [label=path.wasm ...]
// Without a path it measures native/build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm (bun run build:portable-wasm).
import { DawPortableAudioCoreHost } from '../../../public/audio-worklets/daw-portable-audio-core-host-v2.js'

type Case = { name: string, assetRate: number, rate: number, fraction: number }

const sessionRate = 48_000
const blockFrames = 128
const outputFrames = 480_000
const runs = 3

const cases: readonly Case[] = [
  { name: '1.0 whole', assetRate: 48_000, rate: 1, fraction: 0 },
  { name: '1.0 + 0.37', assetRate: 48_000, rate: 1, fraction: 0.37 },
  { name: '44100/48000', assetRate: 44_100, rate: 1, fraction: 0 },
  { name: '1.5', assetRate: 48_000, rate: 1.5, fraction: 0 },
  { name: '2.0', assetRate: 48_000, rate: 2, fraction: 0 },
]

const args = Bun.argv.slice(2)
const voicesFlag = args.indexOf('--voices')
const voiceCounts = voicesFlag === -1 ? [32, 64] : (args[voicesFlag + 1] ?? '').split(',').map(Number)

const builds = args.filter((arg) => arg.includes('=')).map((arg) => {
  const [label, path] = arg.split('=')

  return { label, path }
})

if (builds.length === 0) builds.push({ label: 'built', path: new URL('../../build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url).pathname })

const mixer = (instanceId: number) => ({ instanceId, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] })

const graph = {
  version: 1, revision: 1, masterNodeId: 'master', assets: [],
  nodes: [
    { id: 'track', kind: 'source', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], mixer: mixer(100) },
    { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], mixer: mixer(900) },
  ],
  edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
}

// Seconds to render one case, and the last block's energy so a silent render cannot pass for a fast one.
const render = async (wasmBytes: ArrayBuffer, voices: number, { assetRate, rate, fraction }: Case) => {
  const host = new DawPortableAudioCoreHost({ sampleRate: sessionRate, postMessage: () => undefined, close: () => undefined })

  if (!await host.initialize({ wasmBytes, contractHash: 'bench', maxFramesPerBlock: blockFrames })) throw new Error('The core did not initialize.')
  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: graph })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: true, frame: 0 })

  const assetFrames = Math.floor(assetRate * 10 * rate + 4096)
  const planes = [new Float32Array(assetFrames), new Float32Array(assetFrames)]
  let seed = 11
  const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.1

  for (let frame = 0; frame < assetFrames; frame += 1) {
    planes[0][frame] = noise() + 0.1 * Math.sin(0.05 * frame)
    planes[1][frame] = noise() + 0.1 * Math.sin(0.07 * frame)
  }

  host.handleMessage({ version: 2, type: 'register-asset', requestId: 4, generation: 0,
    asset: { version: 1, assetId: 'bench', frameCount: assetFrames, sampleRateHz: assetRate, channelCount: 2 }, planes })
  host.handleMessage({ version: 2, type: 'schedule-sources', requestId: 5, revision: 1, epoch: 1, events: Array.from({ length: voices }, (_, voice) => ({
    version: 1, epoch: 1, sequence: voice + 1, sourceNodeId: 'track', assetId: 'bench',
    startFrame: 0, stopFrame: outputFrames, sourceOffsetFrame: voice * 37, sourceFrameCount: assetFrames - 4096 - voice * 37, gain: 0.01,
    fadeInStartFrame: 0, fadeInEndFrame: 0, fadeOutStartFrame: outputFrames, fadeOutEndFrame: outputFrames,
    sourceOffsetFraction: fraction, playbackRate: rate,
  })) })

  const left = new Float32Array(blockFrames)
  const right = new Float32Array(blockFrames)
  const output = [[left, right]]
  const start = Bun.nanoseconds()

  for (let block = 0; block < outputFrames / blockFrames; block += 1) host.process([], output)
  const seconds = (Bun.nanoseconds() - start) / 1e9

  if (!left.some((sample) => sample !== 0) || !left.every(Number.isFinite)) throw new Error('The render is silent or not finite.')

  return seconds
}

for (const { label, path } of builds) {
  const wasmBytes = await Bun.file(path).arrayBuffer()

  for (const voices of voiceCounts) {
    for (const benchCase of cases) {
      let best = Infinity

      for (let run = 0; run < runs; run += 1) best = Math.min(best, await render(wasmBytes, voices, benchCase))
      console.log(`wasm ${label} voices=${voices} step=${benchCase.name} -> ${best.toFixed(3)} s for ${voices} stereo voices x 10 s`)
    }
  }
}
