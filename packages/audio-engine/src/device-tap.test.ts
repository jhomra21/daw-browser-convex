import { expect, test } from 'bun:test'
import { createDeviceTapHub, decodeDeviceTapBlock, type DeviceTapBlock } from './device-tap'
import { deviceTapBlockBytes } from './portable-wasm-protocol'
import { nativeGraphNodeId, nativeMasterNodeId } from './native-host-wire'

// The core's block written field by field in either byte order: node 5 with two stages, 3 voices, notes 0 and 61, one playhead.
const encode = (littleEndian: boolean, nodeId = 5n) => {
  const view = new DataView(new ArrayBuffer(deviceTapBlockBytes))
  view.setBigUint64(0, nodeId, littleEndian)
  view.setUint32(8, 128, littleEndian)
  view.setUint32(12, 2, littleEndian)

  const stages = [
    { instanceId: 77n, input: [0.01, 0.04], output: [0.04, 0.16], inputPeak: [0.2, 0.3], outputPeak: [0.5, 0.6], reduction: 6 },
    { instanceId: 0n, input: [0.25, 0.25], output: [0.25, 0.25], inputPeak: [0.5, 0.5], outputPeak: [0.5, 0.5], reduction: 0 },
  ]

  stages.forEach((stage, index) => {
    const base = 16 + index * 56
    view.setBigUint64(base, stage.instanceId, littleEndian)
    view.setUint32(base + 8, index, littleEndian)
    stage.input.forEach((value, channel) => view.setFloat32(base + 16 + channel * 4, value, littleEndian))
    stage.output.forEach((value, channel) => view.setFloat32(base + 24 + channel * 4, value, littleEndian))
    stage.inputPeak.forEach((value, channel) => view.setFloat32(base + 32 + channel * 4, value, littleEndian))
    stage.outputPeak.forEach((value, channel) => view.setFloat32(base + 40 + channel * 4, value, littleEndian))
    view.setFloat32(base + 48, stage.reduction, littleEndian)
  })

  view.setUint32(912, 3, littleEndian)
  view.setUint32(916, 1, littleEndian)
  view.setUint32(920, 1 << 29, littleEndian)
  view.setUint32(932, 1, littleEndian)
  view.setFloat32(936, 0.5, littleEndian)

  return view
}

test('a block decodes the same in either byte order', () => {
  const little = decodeDeviceTapBlock(encode(true), 0, true)
  const big = decodeDeviceTapBlock(encode(false), 0, false)

  expect(little).toEqual(big)
  expect(little?.nodeId).toBe(5n)
  expect(little?.chain.stages[0]).toMatchObject({
    instanceId: 77,
    stageIndex: 0,
    gainReductionDb: 6,
  })
  expect(little?.chain.stages[0]?.input.rms.left).toBeCloseTo(0.1, 6)
  expect(little?.chain.stages[0]?.output.rms.right).toBeCloseTo(0.4, 6)
  expect(little?.chain.stages[1]?.instanceId).toBe(0)
  expect(little?.activity).toEqual({ activeVoices: 3, noteOns: [0, 61], playheads: [0.5] })
})

test('a block of no node, or a short buffer, does not decode', () => {
  expect(decodeDeviceTapBlock(encode(true, 0n), 0, true)).toBeNull()
  expect(decodeDeviceTapBlock(new DataView(new ArrayBuffer(deviceTapBlockBytes - 1)), 0, true)).toBeNull()
})

const blockOf = (trackId: string): DeviceTapBlock => ({
  nodeId: nativeGraphNodeId(trackId),
  chain: { stages: [] },
  activity: { activeVoices: 1, noteOns: [], playheads: [] },
})

test('the tap follows the newest subscriber, and a replaced track hears null', () => {
  const selected: (bigint | null)[] = []
  const hub = createDeviceTapHub((nodeId) => selected.push(nodeId))
  const first: (unknown)[] = []
  const second: (unknown)[] = []
  const stopFirst = hub.subscribeChain('a', (levels) => first.push(levels))
  const stopSecond = hub.subscribeActivity('b', (activity) => second.push(activity))

  expect(selected).toEqual([nativeGraphNodeId('a'), nativeGraphNodeId('b')])
  expect(first).toEqual([null])

  hub.push(blockOf('b'))
  expect(first).toEqual([null])
  expect(second).toEqual([{ activeVoices: 1, noteOns: [], playheads: [] }])

  stopSecond()
  expect(selected.at(-1)).toBe(nativeGraphNodeId('a'))
  stopFirst()
  expect(selected.at(-1)).toBeNull()
})

test('the master chain is the master node of the graph, not a node named "master"', () => {
  const selected: (bigint | null)[] = []
  const hub = createDeviceTapHub((nodeId) => selected.push(nodeId))
  const heard: unknown[] = []
  hub.subscribeChain('master', (levels) => heard.push(levels))
  hub.push({ ...blockOf('a'), nodeId: nativeMasterNodeId, chain: { stages: [] } })

  expect(selected).toEqual([nativeMasterNodeId])
  expect(heard).toEqual([{ stages: [] }])
})

test('two subscribers of one track share the selection', () => {
  const selected: (bigint | null)[] = []
  const hub = createDeviceTapHub((nodeId) => selected.push(nodeId))
  const stopChain = hub.subscribeChain('a', () => undefined)
  const stopActivity = hub.subscribeActivity('a', () => undefined)

  expect(selected).toEqual([nativeGraphNodeId('a')])
  stopChain()
  expect(selected).toEqual([nativeGraphNodeId('a')])
  stopActivity()
  expect(selected).toEqual([nativeGraphNodeId('a'), null])
})

test('a reset tells every subscriber its levels are gone and asks for the selection again', () => {
  const selected: (bigint | null)[] = []
  const hub = createDeviceTapHub((nodeId) => selected.push(nodeId))
  const heard: unknown[] = []
  hub.subscribeChain('a', (levels) => heard.push(levels))
  hub.push(blockOf('a'))
  hub.reset()

  expect(heard).toEqual([{ stages: [] }, null])
  expect(selected).toEqual([nativeGraphNodeId('a'), nativeGraphNodeId('a')])
})
