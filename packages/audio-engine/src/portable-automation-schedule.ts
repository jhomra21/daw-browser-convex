import { getAutomationParameterDescriptor, mixerCoreParameterId, type AutomationEnvelope } from '@daw-browser/shared'
import { getAutomationEnvelopeSchedulePlan } from './automation'
import {
  instrumentLaneOwner,
  instrumentRampStepFrames,
  resolveInstrumentLane,
  type InstrumentIdentity,
  type InstrumentLane,
} from './instrument-automation'
import {
  assertPortableFrameSchedule,
  portableEventWithFrame,
  type PortableFrameScheduleEvent,
  type PortableParameterTarget,
  type PortableSchedulePayload,
} from './portable-frame-scheduling'

export type PortableAutomationEvent = {
  timelineSec: number
  payload: Exclude<PortableSchedulePayload, { type: 'note-on' | 'note-off' }>
}

export const portableParameterTarget = (envelope: AutomationEnvelope): PortableParameterTarget => (
  envelope.target.kind === 'track'
    ? {
      kind: 'parameter',
      scope: 'track',
      trackId: envelope.target.trackId,
      effectInstanceId: envelope.target.effectInstanceId,
      parameterId: mixerCoreParameterId(envelope.parameterId) ?? envelope.parameterId,
    }
    : {
      kind: 'parameter',
      scope: 'master',
      effectInstanceId: envelope.target.effectInstanceId,
      parameterId: mixerCoreParameterId(envelope.parameterId) ?? envelope.parameterId,
    }
)

type AutomationWindow = { playheadSec: number; startLimitSec: number; endLimitSec: number; sampleRateHz: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * An instrument lane as sets in the core's unit. The core slews every instrument value, so a linear ramp becomes sets
 * at a fixed frame interval and the slew joins them; a discrete step is one set at its point.
 */
const compileInstrumentLaneEvents = (
  envelope: AutomationEnvelope,
  trackId: string,
  lane: InstrumentLane,
  window: AutomationWindow,
): readonly PortableAutomationEvent[] => {
  const fallback = getAutomationParameterDescriptor(envelope.parameterId)?.defaultValue ?? 0
  const plan = getAutomationEnvelopeSchedulePlan(envelope, window, fallback)
  const stepSec = instrumentRampStepFrames(window.sampleRateHz) / window.sampleRateHz

  const set = (timelineSec: number, value: number): PortableAutomationEvent => ({
    timelineSec,
    payload: {
      type: 'instrument-parameter',
      target: { kind: 'instrument', trackId },
      parameterTarget: lane.target,
      value: clamp(lane.convert(value), lane.min, lane.max),
    },
  })

  return plan.flatMap((point, index) => {
    const previous = plan[index - 1]

    if (point.kind !== 'ramp' || !previous) return [set(point.timeSec, point.value)]
    const steps = Math.max(1, Math.ceil((point.timeSec - previous.timeSec) / stepSec - 1e-9))

    return Array.from({ length: steps }, (_, step) => {
      const timelineSec = step === steps - 1 ? point.timeSec : previous.timeSec + (step + 1) * stepSec

      return set(timelineSec, previous.value + (point.value - previous.value) * (timelineSec - previous.timeSec) / (point.timeSec - previous.timeSec))
    })
  })
}

/**
 * The one projection from automation envelopes to portable parameter events,
 * shared by live scheduling and export so both honour the same edge semantics
 * as the legacy Web Audio scheduler (a set at the window start, then sets and
 * linear ramps between points). An instrument lane follows the instrument its
 * track plays now, and is dropped when that is another kind or instance.
 */
export const compilePortableAutomationEvents = (
  envelopes: readonly AutomationEnvelope[],
  window: AutomationWindow,
  instruments: ReadonlyMap<string, InstrumentIdentity>,
): readonly PortableAutomationEvent[] => envelopes.flatMap((envelope) => {
  if (!envelope.enabled) return []
  const owner = instrumentLaneOwner(envelope.parameterId)

  if (owner) {
    const lane = resolveInstrumentLane(owner, instruments)

    return lane ? compileInstrumentLaneEvents(envelope, owner.trackId, lane, window) : []
  }

  const fallback = getAutomationParameterDescriptor(envelope.parameterId)?.defaultValue ?? 0
  const plan = getAutomationEnvelopeSchedulePlan(envelope, window, fallback)
  const target = portableParameterTarget(envelope)

  return plan.map((point, index): PortableAutomationEvent => {
    const previous = plan[index - 1]

    return point.kind === 'ramp' && previous
      ? {
        timelineSec: previous.timeSec,
        payload: {
          type: 'parameter-ramp',
          target,
          endTimelineSec: point.timeSec,
          startValue: previous.value,
          endValue: point.value,
        },
      }
      : { timelineSec: point.timeSec, payload: { type: 'parameter-set', target, value: point.value } }
  })
})

/**
 * Export automation in the export's own frame domain: frame 0 is the range
 * start and graph latency is never added, because automation times are
 * timeline times (the graph delays its output, not its parameters).
 */
export const compilePortableExportAutomation = (input: {
  envelopes: readonly AutomationEnvelope[]
  instruments: ReadonlyMap<string, InstrumentIdentity>
  startSec: number
  endSec: number
  sampleRateHz: number
  bpm: number
  revision: number
  epoch: number
}): readonly PortableFrameScheduleEvent[] => {
  const identity = { sampleRateHz: input.sampleRateHz, timeOrigin: { timelineSec: input.startSec, frame: 0 } }

  const events = compilePortableAutomationEvents(input.envelopes, {
    playheadSec: input.startSec,
    startLimitSec: input.startSec,
    endLimitSec: input.endSec,
    sampleRateHz: input.sampleRateHz,
  }, input.instruments)
    .map((event, ordinal) => ({ event: portableEventWithFrame(event.payload, event.timelineSec, identity), ordinal }))
    .toSorted((left, right) => left.event.frame - right.event.frame || left.ordinal - right.ordinal)
    .map(({ event }, index) => ({ ...event, sequence: index + 1 }))

  return assertPortableFrameSchedule({
    revision: input.revision,
    transportEpoch: input.epoch,
    bpm: input.bpm,
    ...identity,
    events,
  }).events
}
