import { getAutomationParameterDescriptor, mixerCoreParameterId } from "@daw-browser/shared"
import type { EffectTimingInput } from "@daw-browser/audio-engine/effects/timing"
import type { AudioCoreGraphSnapshot, AudioCoreInstrumentState } from "@daw-browser/audio-core-contract"
import { resolveGraphProcessor } from "@daw-browser/audio-engine/mixer/resolve-graph-processor"
import type { AudioCoreLiveInstrumentState } from "@daw-browser/audio-engine/instrument-live-state"

export type LiveProcessorParameterValue = {
  parameterId: string
  value: number
}

// What a built-in processor's state patch reads of its parameters at the tempo it is sent at: whether the effect is
// enabled and the input its tail is derived from.
export type ProcessorTiming = {
  enabled?: boolean
  input: EffectTimingInput
}

export type LiveProcessorEditIdentity = {
  id: string
  order: number
  // Restores the engine after a failed save or a cancelled gesture, so no gesture is left holding native.
  rollback?: true
  target: {
    nodeId: string
    instanceId: string
    kindId: number
    incarnation: number
  }
  content: {
    params: object
    state?: Uint8Array
    values?: Readonly<Record<string, number>>
    // `params` is untyped here; the allocator knows its effect, so it captures the timing input beside it.
    timing?: ProcessorTiming
    // An instrument edit that moved only what live parameter events carry: nothing needs publishing for it.
    liveOnly?: true
  }
}

// Why native, or the policy that retries it, definitely did not take a delivery. `claim-failed` is a claimed patch
// whose resolution reported a failure; `native-refused` is a parameter or urgent batch native answered no to.
export type ProcessorRefusal =
  | "invalid" | "stage-failed" | "apply-failed" | "not-claimed" | "claim-failed" | "native-refused" | "unsupported"
  | "preparing" | "stale-revision" | "claim-pending"

// One vocabulary for every leg of a delivery. Only a proof produces `applied`; only a definite refusal of
// every attempt produces `refused`; a lost reply produces neither.
export type ProcessorDeliveryOutcome =
  | { state: "applied" }
  | { state: "superseded"; by: number }
  | { state: "refused"; reason: ProcessorRefusal }
  | { state: "unconfirmed" }
  | { state: "unavailable" }

// Opaque to callers: witnesses and the drain use it to read receipts that are still unanswered.
export type ReceiptHandle = { key: string; serial: number }

export type DeliveryRegistration = { receipt: ReceiptHandle; settled: Promise<ProcessorDeliveryOutcome> }

// `holds`: a preview inside an open gesture; not `holds`: this delivery ends the gesture (a flush or a rollback).
export type ProcessorDelivery = {
  edit: LiveProcessorEditIdentity
  gesture?: { token: string; holds: boolean }
}

// Structural or sampled content with no registry edit: its receipt is answered by the adoption that carries it.
export type PublicationJoin = {
  target: { nodeId: string; instanceId: string }
  contentKey: string
  lifetime: number
}

export type DesiredInstrument = {
  kind: "synth"
  instanceId: string
  state: AudioCoreLiveInstrumentState
} | {
  kind: "sampled"
  instanceId: string
  contentKey: string
  // The Sampler's or Granular's compiled state, whose knob values the live events carry; a Drum Rack has none.
  state?: AudioCoreLiveInstrumentState
}

// All three boundaries key the compiled native configuration, never browser-only params or a request identity.
export const nativeInstrumentContentKey = (state: AudioCoreInstrumentState): string => JSON.stringify(
  Object.fromEntries(Object.entries(state).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)))

// Where a mapped move on an external VST3 parameter goes: the live edit path the plugin card's slider uses.
export type LiveVstParameterSink = {
  enqueue: (event: { instanceId: string; id: number; value: number }) => Promise<'delivered' | 'superseded' | 'rejected'>
}

export type LiveProcessorControlRequest = {
  instanceId: string
  values: readonly LiveProcessorParameterValue[]
  revision?: number
  epoch?: number
  sequence?: number
  edit?: LiveProcessorEditIdentity
}

export type LiveProcessorControlResult =
  | {
      accepted: true
      sequence: number
      // Present only after native progress proved the edit applied: the batch
      // sequence for processors, the urgent-lane sequence for instruments.
      appliedSequence?: number
    }
  | {
      accepted: false
      // `cancelled`: the edit's session or target ended and the persisted draft is the record; nothing is owed.
      // `bridge-error` reports a failed portable-control operation.
      reason: 'unavailable' | 'unprepared' | 'stale' | 'cancelled' | 'unsupported' | 'overflow' | 'bridge-error'
      error?: string
    }

type LiveProcessorControlRejectReason = Extract<
  LiveProcessorControlResult,
  { accepted: false }
>["reason"]

export type LiveProcessorControl = {
  preview: (request: LiveProcessorControlRequest) => LiveProcessorControlResult | Promise<LiveProcessorControlResult>
  flush: (request: LiveProcessorControlRequest) => Promise<LiveProcessorControlResult>
  reenableAutomation: (instanceId: string, parameterIds: readonly string[], revision: number, epoch: number) => Promise<LiveProcessorControlResult>
}

// A graph node's mixer (its fader) is a live parameter target beside its processors; its request identity names the track,
// or "master", as the processor edits do.
const MIXER_INSTANCE_PREFIX = "mixer:"

export const mixerLiveInstanceId = (nodeId: string) => `${MIXER_INSTANCE_PREFIX}${nodeId}`

export const mixerTargetOfLiveInstance = (instanceId: string) => (
  instanceId.startsWith(MIXER_INSTANCE_PREFIX) ? instanceId.slice(MIXER_INSTANCE_PREFIX.length) : undefined
)

// The core instance and parameter targets a live parameter request names: a processor, or a node's mixer (its fader).
export const resolveLiveParameterTarget = (graph: AudioCoreGraphSnapshot, instanceId: string) => {
  const mixerTargetId = mixerTargetOfLiveInstance(instanceId)

  if (mixerTargetId !== undefined) {
    const mixerNodeId = mixerTargetId === "master" ? graph.masterNodeId : mixerTargetId
    const mixer = graph.nodes.find((node) => node.id === mixerNodeId)?.mixer

    return mixer && { instanceId: mixer.instanceId, parameterTargets: new Map((mixer.parameterTargets ?? []).map((entry) => [entry.id, entry.target])) }
  }

  const processor = resolveGraphProcessor(graph, instanceId)

  return processor && { instanceId: processor.processor.instanceId, parameterTargets: processor.parameterTargets }
}

// The live instance and parameter an automation lane drives, as the live parameter path names them. A fader's lane has no
// effect instance: it drives its node's mixer, and the lane's "volume" is the mixer's gain. Undefined for a lane this
// path does not reach, such as an instrument lane, whose session holds nothing back from a schedule.
export const liveParameterOfLane = (
  target: { kind: "master" | "track"; trackId?: string; effectInstanceId?: string },
  parameterId: string,
) => {
  if (target.effectInstanceId) return { instanceId: target.effectInstanceId, parameterId }

  const mixerParameterId = mixerCoreParameterId(parameterId);

  return mixerParameterId && getAutomationParameterDescriptor(parameterId)?.targetKinds.includes(target.kind)
    ? { instanceId: mixerLiveInstanceId(target.kind === "master" ? "master" : target.trackId ?? ""), parameterId: mixerParameterId }
    : undefined
}

export const rejectedLiveProcessorControl = (
  reason: LiveProcessorControlRejectReason,
): LiveProcessorControlResult => ({ accepted: false, reason })
