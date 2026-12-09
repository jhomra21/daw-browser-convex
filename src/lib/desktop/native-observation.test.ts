import { expect, test } from "bun:test"
import { nativeGraphNodeId, type NativeHostDeviceTapFrame } from "@daw-browser/audio-engine/native-host-wire"
import type { DeviceChainLevels, DeviceTapBlock, InstrumentActivity } from "@daw-browser/audio-engine/device-tap"
import { createNativeObservation } from "./native-observation"

const level = { rms: { left: 0.25, right: 0.25 }, peak: { left: 0.5, right: 0.5 } }

const frameOf = (trackId: string, overrides: Partial<NativeHostDeviceTapFrame> = {}): NativeHostDeviceTapFrame => {
  const block: DeviceTapBlock = {
    nodeId: nativeGraphNodeId(trackId),
    chain: { stages: [{ instanceId: 77, stageIndex: 0, input: level, output: level, gainReductionDb: 4 }] },
    activity: { activeVoices: 2, noteOns: [36], playheads: [0.25] },
  }

  return { graphRevision: 5, transportEpoch: 1, sequence: 1n, block, ...overrides }
}

const setup = () => {
  const selected: (bigint | null)[] = []
  let emit: (frame: NativeHostDeviceTapFrame) => void = () => undefined
  const state = { sessionStarted: true, transportEpoch: 1 }

  const observation = createNativeObservation({
    session: {
      onDeviceTapFrame: (listener) => {
        emit = listener

        return () => { emit = () => undefined }
      },
      setDeviceTapNode: async (nodeId) => {
        selected.push(nodeId)

        return { ok: true }
      },
    },
    transportEpoch: () => state.transportEpoch,
    state: () => ({
      sessionStarted: state.sessionStarted,
      sessionGeneration: 1,
      prepared: true,
      preparedProjectId: "project",
      preparedProjectGeneration: 1,
      projectId: "project",
      projectGeneration: 1,
    }),
  })

  const tracks = [{ id: "track-a" }, { id: "track-b" }]
  observation.configure(5, tracks)
  observation.attach()
  observation.promote(5, observation.maps(tracks))

  return { observation, selected, state, emit: (frame: NativeHostDeviceTapFrame) => emit(frame) }
}

test("the host measures the track whose chain is watched, and only while someone watches", async () => {
  const { observation, selected } = setup()
  const stop = observation.subscribeDeviceChainLevels("track-a", () => undefined)
  await Promise.resolve()

  expect(selected).toEqual([nativeGraphNodeId("track-a")])
  stop()
  await Promise.resolve()
  expect(selected).toEqual([nativeGraphNodeId("track-a"), null])
})

test("a frame of the watched track reaches both subscriptions in the engine-neutral shape", () => {
  const { observation, emit } = setup()
  const chains: (DeviceChainLevels | null)[] = []
  const activities: (InstrumentActivity | null)[] = []
  observation.subscribeDeviceChainLevels("track-a", (levels) => chains.push(levels))
  observation.subscribeInstrumentActivity("track-a", (activity) => activities.push(activity))
  emit(frameOf("track-a"))

  expect(chains.at(-1)).toEqual({ stages: [{ instanceId: 77, stageIndex: 0, input: level, output: level, gainReductionDb: 4 }] })
  expect(activities.at(-1)).toEqual({ activeVoices: 2, noteOns: [36], playheads: [0.25] })
})

test("a frame of another track, a stale revision or epoch, or a repeated sequence is ignored", () => {
  const { observation, state, emit } = setup()
  const chains: (DeviceChainLevels | null)[] = []
  observation.subscribeDeviceChainLevels("track-a", (levels) => chains.push(levels))
  chains.length = 0
  emit(frameOf("track-b"))
  emit(frameOf("track-a", { graphRevision: 4 }))
  state.transportEpoch = 2
  emit(frameOf("track-a"))
  state.transportEpoch = 1
  expect(chains).toEqual([])

  emit(frameOf("track-a", { sequence: 7n }))
  emit(frameOf("track-a", { sequence: 7n }))
  expect(chains).toHaveLength(1)
})

test("a new publication asks the host for the selection again", async () => {
  const { observation, selected } = setup()
  observation.subscribeDeviceChainLevels("track-a", () => undefined)
  await Promise.resolve()
  observation.promote(6, observation.maps([{ id: "track-a" }]))
  await Promise.resolve()

  expect(selected).toEqual([nativeGraphNodeId("track-a"), nativeGraphNodeId("track-a")])
})

test("a watched track the new graph no longer has hears null", () => {
  const { observation } = setup()
  const chains: (DeviceChainLevels | null)[] = []
  observation.subscribeDeviceChainLevels("track-b", (levels) => chains.push(levels))
  observation.promote(6, observation.maps([{ id: "track-a" }]))

  expect(chains.at(-1)).toBeNull()
})
