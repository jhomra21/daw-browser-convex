import { nativeGraphNodeId, nativeMasterNodeId } from './native-host-wire'
import { deviceTapBlockBytes } from './portable-wasm-protocol'

// What the audio core measures of the one track the UI is watching: the level into and out of every device of its chain,
// the gain a Gate, Compressor or Limiter takes off, and what its instrument is doing. The core fills the same block
// (daw_audio_device_tap_block) in the browser and on the Mac host; this is its decoded form and the one subscription
// both engines answer.

export type DeviceLevel = {
  rms: { left: number; right: number }
  peak: { left: number; right: number }
}

export type DeviceStageLevels = {
  // The processor instance (deviceInstanceId of the effect id); 0 for a stage the Mac host renders itself, such as a VST3.
  instanceId: number
  // The device's place in the track's chain, in chain order.
  stageIndex: number
  input: DeviceLevel
  output: DeviceLevel
  // Decibels taken off in the interval, 0 or above; 0 for a device that does not reduce gain.
  gainReductionDb: number
}

export type DeviceChainLevels = { stages: readonly DeviceStageLevels[] }

export type InstrumentActivity = {
  activeVoices: number
  // The MIDI notes struck since the last report. A Drum Rack pad flashes on its note.
  noteOns: readonly number[]
  // Where each sounding Sampler or Drum Rack voice is in its sample, as a fraction of the source (0 to 1).
  playheads: readonly number[]
}

export type DeviceTapBlock = {
  nodeId: bigint
  chain: DeviceChainLevels
  activity: InstrumentActivity
}

const maximumStages = 16
const stageBytes = 56
const stagesOffset = 16
const voicesOffset = 912
const noteBitsOffset = 916
const playheadCountOffset = 932
const playheadsOffset = 936
const maximumPlayheads = 8

const readLevel = (view: DataView, offset: number, squareOffset: number, peakOffset: number, littleEndian: boolean): DeviceLevel => ({
  rms: {
    left: Math.sqrt(Math.max(0, view.getFloat32(offset + squareOffset, littleEndian))),
    right: Math.sqrt(Math.max(0, view.getFloat32(offset + squareOffset + 4, littleEndian))),
  },
  peak: {
    left: view.getFloat32(offset + peakOffset, littleEndian),
    right: view.getFloat32(offset + peakOffset + 4, littleEndian),
  },
})

// The core's block as bytes in either byte order: the Wasm worklet posts it little-endian, the Mac host writes it big-endian.
// A block of no node (nothing selected, or the node is not rendering) decodes to null.
export const decodeDeviceTapBlock = (view: DataView, offset: number, littleEndian: boolean): DeviceTapBlock | null => {
  if (view.byteLength < offset + deviceTapBlockBytes) return null
  const nodeId = view.getBigUint64(offset, littleEndian)
  const stageCount = view.getUint32(offset + 12, littleEndian)
  const playheadCount = view.getUint32(offset + playheadCountOffset, littleEndian)

  if (nodeId === 0n || stageCount > maximumStages || playheadCount > maximumPlayheads) return null
  const stages: DeviceStageLevels[] = []

  for (let index = 0; index < stageCount; index += 1) {
    const base = offset + stagesOffset + index * stageBytes

    stages.push({
      instanceId: Number(view.getBigUint64(base, littleEndian)),
      stageIndex: view.getUint32(base + 8, littleEndian),
      input: readLevel(view, base, 16, 32, littleEndian),
      output: readLevel(view, base, 24, 40, littleEndian),
      gainReductionDb: Math.max(0, view.getFloat32(base + 48, littleEndian)),
    })
  }

  const noteOns: number[] = []

  for (let note = 0; note < 128; note += 1) {
    if ((view.getUint32(offset + noteBitsOffset + (note >> 5) * 4, littleEndian) >>> (note & 31) & 1) === 1) noteOns.push(note)
  }

  const playheads: number[] = []

  for (let index = 0; index < playheadCount; index += 1) {
    playheads.push(Math.min(1, Math.max(0, view.getFloat32(offset + playheadsOffset + index * 4, littleEndian))))
  }

  return {
    nodeId,
    chain: { stages },
    activity: { activeVoices: view.getUint32(offset + voicesOffset, littleEndian), noteOns, playheads },
  }
}

type Subscriber = {
  trackId: string
  nodeId: bigint
  deliver: (block: DeviceTapBlock | null) => void
}

// The subscriptions of one engine's tap. The core measures one node at a time, the track subscribed to last, so a new
// subscription takes the tap and the track it replaced hears null.
export const createDeviceTapHub = (selectNode: (nodeId: bigint | null) => void) => {
  const subscribers: Subscriber[] = []
  let selected: Subscriber | undefined

  const reconcile = () => {
    const next = subscribers.at(-1)

    if (next?.nodeId === selected?.nodeId) return
    selected = next

    for (const subscriber of subscribers) {
      if (subscriber.nodeId !== next?.nodeId) subscriber.deliver(null)
    }

    selectNode(next?.nodeId ?? null)
  }

  const subscribe = (trackId: string, deliver: Subscriber['deliver']) => {
    // The effects target "master" is the graph's master node, which the graph names by its route target.
    const subscriber = { trackId, nodeId: trackId === 'master' ? nativeMasterNodeId : nativeGraphNodeId(trackId), deliver }
    subscribers.push(subscriber)
    reconcile()

    return () => {
      const index = subscribers.indexOf(subscriber)

      if (index < 0) return
      subscribers.splice(index, 1)
      reconcile()
    }
  }

  return {
    subscribeChain: (trackId: string, listener: (levels: DeviceChainLevels | null) => void) =>
      subscribe(trackId, (block) => listener(block?.chain ?? null)),
    subscribeActivity: (trackId: string, listener: (activity: InstrumentActivity | null) => void) =>
      subscribe(trackId, (block) => listener(block?.activity ?? null)),
    push: (block: DeviceTapBlock) => {
      for (const subscriber of subscribers) {
        if (subscriber.nodeId === block.nodeId) subscriber.deliver(block)
      }
    },
    // The engine behind the tap changed: whatever it measured is gone, and the selection must be asked for again.
    // `kept` names the nodes whose levels are still good (a new publication keeps every track it still has).
    reset: (kept: (nodeId: bigint) => boolean = () => false) => {
      for (const subscriber of subscribers) {
        if (!kept(subscriber.nodeId)) subscriber.deliver(null)
      }

      if (selected) selectNode(selected.nodeId)
    },
  }
}

export type DeviceTapHub = ReturnType<typeof createDeviceTapHub>

// The id the core gives a built-in device: the effect's id hashed, as the graph contract writes it.
export { processorInstanceId as deviceInstanceId } from './mixer/graph-contract'
