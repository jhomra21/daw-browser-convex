export type PortableScheduleIdentity = {
  revision: number
  transportEpoch: number
  sampleRateHz: number
  bpm: number
  timeOrigin: {
    timelineSec: number
    frame: number
  }
}

export type PortableInstrumentTarget = {
  kind: 'instrument'
  trackId: string
}

export type PortableParameterTarget = {
  kind: 'parameter'
  scope: 'track' | 'master'
  trackId?: string
  effectInstanceId?: string
  parameterId: string
}

export type PortableScheduleTarget = PortableInstrumentTarget | PortableParameterTarget

export const portableExpressionKinds = ['pitch-bend', 'mod-wheel', 'pressure', 'slide'] as const

export type PortableExpressionKind = typeof portableExpressionKinds[number]

export const isPortableExpressionKind = <Value>(value: Value): value is Value & PortableExpressionKind => (
  portableExpressionKinds.some((kind) => kind === value)
)

/** Bend runs -1..1, the others 0..1. */
export const portableExpressionValueValid = (kind: PortableExpressionKind, value: number) => (
  Number.isFinite(value) && value >= (kind === 'pitch-bend' ? -1 : 0) && value <= 1
)

export type PortableFrameScheduleEvent =
  | {
    frame: number
    sequence: number
    type: 'instrument-expression'
    target: PortableInstrumentTarget
    expression: PortableExpressionKind
    /** 0 moves the whole instrument; a note id moves only that note's voices. */
    noteId: number
    value: number
  }
  | {
    frame: number
    sequence: number
    type: 'note-on'
    target: PortableInstrumentTarget
    noteId: number
    pitch: number
    velocity: number
  }
  | {
    frame: number
    sequence: number
    type: 'note-off'
    target: PortableInstrumentTarget
    noteId: number
    pitch: number
  }
  | {
    frame: number
    sequence: number
    type: 'instrument-parameter'
    target: PortableInstrumentTarget
    /** The core's parameter target id for the instrument's kind, in the core's own unit. */
    parameterTarget: number
    value: number
  }
  | {
    frame: number
    sequence: number
    type: 'parameter-set' | 'parameter-restore'
    target: PortableParameterTarget
    value: number
  }
  | {
    frame: number
    sequence: number
    type: 'parameter-ramp'
    target: PortableParameterTarget
    startFrame: number
    endFrame: number
    startValue: number
    endValue: number
    interpolation: 'linear'
  }

/** What an instrument plays: its notes and the expression that moves them. */
export type InstrumentScheduleEvent = Extract<PortableFrameScheduleEvent, { type: 'note-on' | 'note-off' | 'instrument-expression' }>

/** A schedule event before its timeline time is resolved to a frame; shared by the live and export compilers. */
export type PortableSchedulePayload =
  | {
    type: 'instrument-expression'
    target: PortableInstrumentTarget
    expression: PortableExpressionKind
    noteId: number
    value: number
  }
  | {
    type: 'note-on'
    target: PortableInstrumentTarget
    noteId: number
    pitch: number
    velocity: number
  }
  | {
    type: 'note-off'
    target: PortableInstrumentTarget
    noteId: number
    pitch: number
  }
  | {
    type: 'instrument-parameter'
    target: PortableInstrumentTarget
    parameterTarget: number
    value: number
  }
  | {
    type: 'parameter-set' | 'parameter-restore'
    target: PortableParameterTarget
    value: number
  }
  | {
    type: 'parameter-ramp'
    target: PortableParameterTarget
    endTimelineSec: number
    startValue: number
    endValue: number
  }

export type PortableFrameSchedule = PortableScheduleIdentity & {
  events: readonly PortableFrameScheduleEvent[]
}

export type PortableFrameScheduleBlock = {
  startFrame: number
  frameCount: number
  events: readonly (PortableFrameScheduleEvent & { frameOffset: number })[]
}

type ScheduleValue = string | number | boolean | null | readonly ScheduleValue[] | ScheduleObject

type ScheduleObject = { [key: string]: ScheduleValue }

// The core's widest instrument registry (Synth) ends at target 24; a larger id can name no parameter.
const maxInstrumentParameterTarget = 32

const isNumber = <Value>(value: Value): value is Value & number => typeof value === 'number'
const isString = <Value>(value: Value): value is Value & string => typeof value === 'string'
const positiveSafeInteger = <Value>(value: Value): value is Value & number => isNumber(value) && Number.isSafeInteger(value) && value > 0
const nonnegativeSafeInteger = <Value>(value: Value): value is Value & number => isNumber(value) && Number.isSafeInteger(value) && value >= 0
const finiteNumber = <Value>(value: Value): value is Value & number => isNumber(value) && Number.isFinite(value)

const isRecord = <Value>(value: Value): value is Value & ScheduleObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const validTarget = <Value>(target: Value): boolean => (
  isRecord(target)
  && (target.kind === 'instrument'
    ? isString(target.trackId) && target.trackId.length > 0
    : isString(target.parameterId) && target.parameterId.length > 0
      && (target.scope === 'master' || isString(target.trackId) && target.trackId.length > 0))
)

const validEvent = <Value>(event: Value): event is Value & PortableFrameScheduleEvent => (
  isRecord(event)
  && nonnegativeSafeInteger(event.frame)
  && positiveSafeInteger(event.sequence)
  && validTarget(event.target)
  && (event.type === 'instrument-expression'
    ? isRecord(event.target) && event.target.kind === 'instrument' && nonnegativeSafeInteger(event.noteId)
      && isPortableExpressionKind(event.expression)
      && finiteNumber(event.value) && portableExpressionValueValid(event.expression, event.value)
    : event.type === 'instrument-parameter'
    ? isRecord(event.target) && event.target.kind === 'instrument'
      && positiveSafeInteger(event.parameterTarget) && event.parameterTarget <= maxInstrumentParameterTarget
      && finiteNumber(event.value)
    : event.type === 'note-on'
    ? nonnegativeSafeInteger(event.pitch) && event.pitch <= 127
      && positiveSafeInteger(event.noteId)
      && finiteNumber(event.velocity) && event.velocity >= 0 && event.velocity <= 1
    : event.type === 'note-off'
      ? nonnegativeSafeInteger(event.pitch) && event.pitch <= 127 && positiveSafeInteger(event.noteId)
    : event.type === 'parameter-ramp'
      ? nonnegativeSafeInteger(event.startFrame)
        && nonnegativeSafeInteger(event.endFrame)
        && event.startFrame === event.frame
        && event.endFrame > event.startFrame
        && finiteNumber(event.startValue)
        && finiteNumber(event.endValue)
        && event.interpolation === 'linear'
      : finiteNumber(event.value))
)

export const isPortableFrameSchedule = <Value>(value: Value): value is Value & PortableFrameSchedule => {
  if (!isRecord(value) || !isRecord(value.timeOrigin) || !Array.isArray(value.events)) return false

  if (
    !positiveSafeInteger(value.revision)
    || !positiveSafeInteger(value.transportEpoch)
    || !positiveSafeInteger(value.sampleRateHz)
    || !finiteNumber(value.bpm) || value.bpm <= 0
    || !finiteNumber(value.timeOrigin.timelineSec)
    || !nonnegativeSafeInteger(value.timeOrigin.frame)
  ) return false
  let priorFrame = -1
  let priorSequence = 0
  const sequences = new Set<number>()

  for (const event of value.events) {
    if (!validEvent(event) || sequences.has(event.sequence)) return false

    if (event.frame < value.timeOrigin.frame || event.frame < priorFrame || event.frame === priorFrame && event.sequence <= priorSequence) {
      return false
    }

    sequences.add(event.sequence)
    priorFrame = event.frame
    priorSequence = event.sequence
  }

  return true
}

export const assertPortableFrameSchedule = (value: PortableFrameSchedule): PortableFrameSchedule => {
  if (!isPortableFrameSchedule(value)) throw new Error('Portable frame schedule has invalid identity or event ordering.')

  return value
}

export const isPortableFrameScheduleCurrent = (
  schedule: PortableFrameSchedule,
  identity: Pick<PortableScheduleIdentity, 'revision' | 'transportEpoch'>,
) => schedule.revision === identity.revision && schedule.transportEpoch === identity.transportEpoch

export const portableFrameAtTimelineTime = (
  identity: Pick<PortableScheduleIdentity, 'sampleRateHz' | 'timeOrigin'>,
  timelineSec: number,
) => identity.timeOrigin.frame + Math.round((timelineSec - identity.timeOrigin.timelineSec) * identity.sampleRateHz)

export const portableEventWithFrame = (
  event: PortableSchedulePayload,
  timelineSec: number,
  identity: Pick<PortableFrameSchedule, 'sampleRateHz' | 'timeOrigin'>,
): PortableFrameScheduleEvent => {
  const frame = portableFrameAtTimelineTime(identity, timelineSec)

  if (event.type === 'parameter-ramp') {
    return {
      endFrame: portableFrameAtTimelineTime(identity, event.endTimelineSec),
      endValue: event.endValue,
      frame,
      interpolation: 'linear',
      sequence: 0,
      startFrame: frame,
      startValue: event.startValue,
      target: event.target,
      type: event.type,
    }
  }

  return { ...event, frame, sequence: 0 }
}

export const eventsForPortableFrameBlock = (
  schedule: PortableFrameSchedule,
  startFrame: number,
  frameCount: number,
): PortableFrameScheduleBlock => {
  if (!nonnegativeSafeInteger(startFrame) || !positiveSafeInteger(frameCount)) {
    throw new Error('Portable frame block bounds are invalid.')
  }

  assertPortableFrameSchedule(schedule)
  const endFrame = startFrame + frameCount

  return {
    startFrame,
    frameCount,
    events: schedule.events.flatMap((event) => (
      event.frame < startFrame || event.frame >= endFrame
        ? []
        : [{ ...event, frameOffset: event.frame - startFrame }]
    )),
  }
}
