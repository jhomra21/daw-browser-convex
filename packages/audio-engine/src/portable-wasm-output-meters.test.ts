import { expect, test } from 'bun:test'
import { decodeOutputMeterBlock, type OutputMeterEntry } from './output-meter'
import { nativeGraphNodeId, nativeMasterNodeId } from './native-host-wire'
import type { PortableWasmControlMessage, PortableWasmStatusMessage } from './portable-wasm-protocol'

const hostV2Url = new URL('../../../public/audio-worklets/daw-portable-audio-core-host-v2.js', import.meta.url)

// The tracked artifact, not the untracked build tree: a checkout whose build predates the meter exports must not fail these tests.
const wasmUrl = new URL('../../../public/audio-core/daw-audio-core.wasm', import.meta.url)

const mixerTargets = [
  { id: 'mixer.gain', target: 26, minValue: 0, maxValue: 4 },
  { id: 'mixer.pan', target: 27, minValue: -1, maxValue: 1 },
  { id: 'mixer.mute', target: 28, minValue: 0, maxValue: 1 },
  { id: 'mixer.solo', target: 29, minValue: 0, maxValue: 1 },
]

type Track = { id: string; value: number; gain?: number; muted?: boolean; soloed?: boolean }

const graphOf = (tracks: readonly Track[], revision = 1) => ({
  version: 1, revision, masterNodeId: '$master', assets: [],
  nodes: [
    ...tracks.map((track, index) => ({
      id: track.id, kind: 'source', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
      mixer: { instanceId: 100 + index, gain: track.gain ?? 1, pan: 0, muted: track.muted ?? false, soloed: track.soloed ?? false, parameterTargets: mixerTargets },
    })),
    { id: '$master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
      mixer: { instanceId: 900, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: mixerTargets } },
  ],
  edges: tracks.map((track) => ({ version: 1, id: `${track.id}-master`, fromNodeId: track.id, toNodeId: '$master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 })),
})

// A host on the built core playing a constant on each track, as the product feeds clips.
const play = async (tracks: readonly Track[], sampleRate = 48_000) => {
  const { DawPortableAudioCoreHost } = await import(hostV2Url.href)
  const messages: PortableWasmStatusMessage[] = []
  const host = new DawPortableAudioCoreHost({ sampleRate, postMessage: (message: PortableWasmStatusMessage) => messages.push(message), close: () => undefined })
  expect(await host.initialize({ wasmBytes: await Bun.file(wasmUrl).arrayBuffer(), contractHash: 'test-contract', maxFramesPerBlock: 128 })).toBe(true)
  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: graphOf(tracks) })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: true, frame: 0 })
  schedule(host, tracks, 1)

  return { host, messages }
}

type HostControl<Type extends PortableWasmControlMessage['type']> = Omit<Extract<PortableWasmControlMessage, { type: Type }>, 'version'> & { version: number }

type HostMessage = HostControl<'register-asset'> | HostControl<'schedule-sources'>

const schedule = (host: { handleMessage: (message: HostMessage) => void }, tracks: readonly Track[], revision: number) => {
  const frames = 480_000

  tracks.forEach((track, index) => {
    const assetId = `constant-${revision}-${track.id}`
    host.handleMessage({ version: 2, type: 'register-asset', requestId: 100 * revision + index, generation: 0,
      asset: { version: 1, assetId, frameCount: frames, sampleRateHz: 48_000, channelCount: 2 },
      planes: [new Float32Array(frames).fill(track.value), new Float32Array(frames).fill(track.value)] })
  })

  host.handleMessage({ version: 2, type: 'schedule-sources', requestId: 1_000 + revision, revision, epoch: 1, events: tracks.map((track, index) => ({
    version: 1, epoch: 1, sequence: 10 * revision + index, sourceNodeId: track.id, assetId: `constant-${revision}-${track.id}`, startFrame: 0, stopFrame: frames,
    sourceOffsetFrame: 0, sourceFrameCount: frames, gain: 1, fadeInStartFrame: 0, fadeInEndFrame: 0, fadeOutStartFrame: frames, fadeOutEndFrame: frames,
  })) })
}

const render = (host: { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean }, blocks: number) => {
  for (let block = 0; block < blocks; block += 1) host.process([], [[new Float32Array(128), new Float32Array(128)]])
}

const meterMessages = (messages: readonly PortableWasmStatusMessage[]) => messages.flatMap((message) => message.type === 'output-meters'
  ? [{ entries: decodeOutputMeterBlock(new DataView(message.bytes.buffer, message.bytes.byteOffset, message.bytes.byteLength), 0, true) ?? [], frames: new DataView(message.bytes.buffer, message.bytes.byteOffset).getUint32(0, true) }]
  : [])

const levelOf = (entries: readonly OutputMeterEntry[], nodeId: bigint) => entries.find((entry) => entry.nodeId === nodeId)

test('the host measures nothing and posts nothing until the main thread asks for meters', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }])
  render(host, 40)
  expect(meterMessages(messages)).toEqual([])
})

test('the host posts each track and the master about thirty times a second, as the post-fader level', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }, { id: 'b', value: 0.5, gain: 0.5 }, { id: 'c', value: 0.5, muted: true }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 20)
  const posted = meterMessages(messages)
  expect(posted.length).toBe(1)
  expect(posted[0]?.frames).toBeGreaterThanOrEqual(1600)
  expect(posted[0]?.frames).toBeLessThan(1600 + 128)
  const entries = posted[0]?.entries ?? []
  expect(entries.length).toBe(4)
  expect(levelOf(entries, nativeGraphNodeId('a'))?.left).toBeCloseTo(0.5, 3)
  expect(levelOf(entries, nativeGraphNodeId('a'))?.right).toBeCloseTo(0.5, 3)
  expect(levelOf(entries, nativeGraphNodeId('b'))?.left).toBeCloseTo(0.25, 3)
  expect(levelOf(entries, nativeGraphNodeId('c'))?.left).toBe(0)
  expect(levelOf(entries, nativeMasterNodeId)?.left).toBeCloseTo(0.75, 3)
  expect(entries.every((entry) => !entry.clipped)).toBe(true)
})

test('the host reports a peak over full scale as clipped and a muted or unsoloed track as silent', async () => {
  const { host, messages } = await play([{ id: 'a', value: 1.5 }, { id: 'b', value: 0.5, soloed: false }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 20)
  const entries = meterMessages(messages)[0]?.entries ?? []
  expect(levelOf(entries, nativeGraphNodeId('a'))).toMatchObject({ left: 1, clipped: true })
  expect(levelOf(entries, nativeGraphNodeId('b'))?.clipped).toBe(false)
  expect(levelOf(entries, nativeMasterNodeId)?.clipped).toBe(true)
})

test('the host keeps the loudest peak of the interval, so a clip between two quiet blocks is not lost', async () => {
  const { host, messages } = await play([{ id: 'a', value: 1.5 }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 2)
  host.handleMessage({ version: 2, type: 'transport', requestId: 4, epoch: 2, running: false, frame: 0 })
  render(host, 18)
  expect(levelOf(meterMessages(messages)[0]?.entries ?? [], nativeGraphNodeId('a'))?.clipped).toBe(true)
})

test('the meters fall to zero once the transport stops', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 20)
  host.handleMessage({ version: 2, type: 'transport', requestId: 4, epoch: 2, running: false, frame: 0 })
  render(host, 40)
  const last = meterMessages(messages).at(-1)?.entries ?? []
  expect(levelOf(last, nativeGraphNodeId('a'))).toEqual({ nodeId: nativeGraphNodeId('a'), left: 0, right: 0, clipped: false })
  expect(levelOf(last, nativeMasterNodeId)?.left).toBe(0)
})

test('turning meters off stops the messages and turning them on again starts a fresh interval', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 20)
  host.handleMessage({ version: 2, type: 'meters', enabled: false })
  render(host, 40)
  expect(meterMessages(messages).length).toBe(1)
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 8)
  expect(meterMessages(messages).length).toBe(1)
  render(host, 8)
  expect(meterMessages(messages).length).toBe(2)
  expect(meterMessages(messages)[1]?.frames).toBeLessThan(1600 + 128)
})

test('the interval follows the sample rate of the context', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }], 44_100)
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 11)
  expect(meterMessages(messages).length).toBe(0)
  render(host, 1)
  expect(meterMessages(messages)[0]?.frames).toBe(1536)
})

test('a track added while playing appears in the next message and the fold never mixes two graphs', async () => {
  const { host, messages } = await play([{ id: 'a', value: 0.5 }])
  host.handleMessage({ version: 2, type: 'meters', enabled: true })
  render(host, 20)
  const next = [{ id: 'a', value: 0.5 }, { id: 'b', value: 0.25 }]
  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 5, snapshot: graphOf(next, 2) })
  host.handleMessage({ version: 2, type: 'install-schedule', requestId: 6, schedule: { version: 1, revision: 2, transportEpoch: 1, sampleRateHz: 48_000, bpm: 120, timeOrigin: { timelineSec: 0, frame: 0 }, events: [] } })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 7, revision: 2 })
  schedule(host, next.slice(1), 2)
  render(host, 40)
  const posted = meterMessages(messages)
  const last = posted.at(-1)
  expect(posted[0]?.entries.length).toBe(2)
  expect(last?.entries.length).toBe(3)
  expect(levelOf(last?.entries ?? [], nativeGraphNodeId('b'))?.left).toBeCloseTo(0.25, 3)
  expect(posted.every((message) => message.frames < 1600 + 128)).toBe(true)
})
