import type { ArpeggiatorParams } from './effects-params'

export const arpeggiatorStepBeats = (
  rate: ArpeggiatorParams['rate'],
  rateMode: ArpeggiatorParams['rateMode'] = 'sync',
  freeMs = 125,
  bpm = 120,
) => {
  if (rateMode === 'free') return freeMs * bpm / 60000
  const [fraction, feel] = rate.split(/(?=[dt]$)/)
  const denominator = Number(fraction?.split('/')[1] ?? 16)
  const straight = 4 / denominator

  return feel === 'd' ? straight * 1.5 : feel === 't' ? straight * (2 / 3) : straight
}

export const arpeggiatorStepSeconds = (params: Pick<ArpeggiatorParams, 'rate'> & Partial<Pick<ArpeggiatorParams, 'rateMode' | 'freeMs'>>, bpm: number) => (
  params.rateMode === 'free' ? (params.freeMs ?? 125) / 1000 : arpeggiatorStepBeats(params.rate) * 60 / bpm
)

export const arpeggiatorRetriggerBeat = (
  beat: number,
  retrigger: ArpeggiatorParams['retrigger'],
  interval: number,
) => retrigger === 'beat' ? Math.ceil(beat / interval - 1e-9) * interval : beat

export const arpeggiatorParamsEqual = (
  left: ArpeggiatorParams | undefined,
  right: ArpeggiatorParams | undefined,
) => left === right || (
  left !== undefined && right !== undefined
  && left.enabled === right.enabled && left.pattern === right.pattern && left.rate === right.rate
  && left.rateMode === right.rateMode && left.freeMs === right.freeMs && left.distance === right.distance
  && left.steps === right.steps && left.patternOffset === right.patternOffset && left.gate === right.gate
  && left.hold === right.hold && left.retrigger === right.retrigger && left.interval === right.interval
  && left.repeats === right.repeats && left.velocityEnabled === right.velocityEnabled
  && left.velocityDecay === right.velocityDecay && left.velocityTarget === right.velocityTarget
)

export type ArpeggiatorHeldNote = { pitch: number; velocity: number }

export type ArpeggiatorStep = { step: number; beat: number; length: number; pitch: number; velocity: number }

// A seeded Fisher-Yates permutation: the same notes and salt always give the same order, so clips render the same every time.
const seededShuffle = (input: readonly ArpeggiatorHeldNote[], seedNotes: readonly ArpeggiatorHeldNote[], salt = 0) => {
  const output = [...input]

  const signature = seedNotes.reduce((acc, note, index) => {
    const mixed = (acc ^ ((note.pitch + index * 131) >>> 0)) >>> 0

    return ((mixed << 5) - mixed) >>> 0
  }, 0)

  let state = ((signature ^ Math.imul(salt, 0x9e3779b9)) >>> 0) || 1

  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }

  for (let index = output.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    const current = output[index]
    const next = output[target]

    if (current && next) {
      output[index] = next
      output[target] = current
    }
  }

  return output
}

const noteOrder = (
  held: readonly ArpeggiatorHeldNote[],
  style: ArpeggiatorParams['pattern'],
  seedNotes: readonly ArpeggiatorHeldNote[] = held,
): ArpeggiatorHeldNote[] => {
  const byPitch = new Map<number, ArpeggiatorHeldNote>()

  for (const note of held) {
    const previous = byPitch.get(note.pitch)

    if (!previous || note.velocity > previous.velocity) byPitch.set(note.pitch, note)
  }

  const notes = [...byPitch.values()]
  const sorted = notes.toSorted((a, b) => a.pitch - b.pitch)

  if (sorted.length < 2) return sorted

  const reversed = sorted.toReversed()
  const unique = (sequence: readonly ArpeggiatorHeldNote[]) => sequence.filter((note, index) => sequence.findIndex((candidate) => candidate.pitch === note.pitch) === index)
  const interleave = (low: readonly ArpeggiatorHeldNote[], high: readonly ArpeggiatorHeldNote[]) => low.flatMap((note, index) => [note, high[index]]).filter((note): note is ArpeggiatorHeldNote => note !== undefined)
  const extremesInward = interleave(sorted, reversed)
  const converge = unique(extremesInward)
  const highest = sorted.at(-1)


  switch (style) {
    case 'down': return reversed
    case 'updown': return [...sorted, ...sorted.slice(0, -1).toReversed()]
    case 'downup': return [...reversed, ...sorted.slice(1)]
    case 'up-and-down': return [...sorted, ...reversed]
    case 'down-and-up': return [...reversed, ...sorted]
    case 'converge': return converge
    case 'diverge': return converge.toReversed()
    case 'con-and-diverge': return [...converge, ...converge.toReversed().slice(1, -1)]
    case 'pinky-up': return sorted.slice(0, -1).flatMap((note) => highest === undefined ? [note] : [note, highest])
    case 'pinky-updown': return [
      ...sorted.slice(0, -1).flatMap((note) => highest === undefined ? [note] : [note, highest]),
      ...sorted.slice(1, -2).toReversed().flatMap((note) => highest === undefined ? [note] : [note, highest]),
    ]
    case 'thumb-up': return sorted.slice(1).flatMap((note) => sorted[0] === undefined ? [note] : [sorted[0], note])
    case 'thumb-updown': return [
      ...sorted.slice(1).flatMap((note) => sorted[0] === undefined ? [note] : [sorted[0], note]),
      ...sorted.slice(2, -1).toReversed().flatMap((note) => sorted[0] === undefined ? [note] : [sorted[0], note]),
    ]
    case 'play-order': return [...notes]
    case 'chord-trigger': return [...notes]
    case 'up':
    default: return sorted
    case 'random':
    case 'random-once': return seededShuffle(sorted, seedNotes)
    case 'random-other': return seededShuffle(sorted, seedNotes)
  }
}

type ArpeggiatorOptions = Pick<ArpeggiatorParams, 'pattern' | 'rate' | 'gate'>
  & Partial<Pick<ArpeggiatorParams, 'distance' | 'steps' | 'patternOffset' | 'rateMode' | 'freeMs'
    | 'velocityEnabled' | 'velocityDecay' | 'velocityTarget' | 'repeats' | 'retrigger' | 'interval'>>

export const arpeggiatorSequence = (
  held: readonly ArpeggiatorHeldNote[],
  params: Pick<ArpeggiatorParams, 'pattern'> & Partial<Pick<ArpeggiatorParams, 'distance' | 'steps' | 'patternOffset'>>,
): ArpeggiatorHeldNote[] => {
  const base = noteOrder(held, params.pattern === 'play-order' || params.pattern === 'chord-trigger' ? 'play-order' : 'up')
  const steps = params.steps ?? 0
  const distance = params.distance ?? 12

  const expanded = Array.from({ length: Math.max(1, steps + 1) }, (_, transpose) => (
    base.map((note) => ({ ...note, pitch: note.pitch + transpose * distance }))
  )).flat()

  if (expanded.length === 0) return []

  const ordered = params.pattern === 'play-order' || params.pattern === 'chord-trigger'
    ? expanded
    : params.pattern === 'random-once'
      ? noteOrder(expanded, params.pattern, base)
      : noteOrder(expanded, params.pattern)

  const offset = params.patternOffset ?? 0
  const rotate = ((offset % ordered.length) + ordered.length) % ordered.length

  return [...ordered.slice(rotate), ...ordered.slice(0, rotate)]
}

const edgeTolerance = 1e-9

export const arpeggiatorSteps = (
  held: readonly ArpeggiatorHeldNote[],
  params: ArpeggiatorOptions,
  fromBeat: number,
  toBeat: number,
  bpm = 120,
  retriggerBeat = 0,
  repeatStartBeat = 0,
): ArpeggiatorStep[] => {
  const sequence = arpeggiatorSequence(held, params)
  const stepBeats = arpeggiatorStepBeats(params.rate, params.rateMode, params.freeMs, bpm)
  const length = stepBeats * params.gate

  if (sequence.length === 0 || length <= 0) return []
  const steps: ArpeggiatorStep[] = []
  const cycles = new Map<number, ArpeggiatorHeldNote[]>()
  const start = Math.ceil((fromBeat - retriggerBeat) / stepBeats - edgeTolerance)
  const end = Math.ceil((toBeat - retriggerBeat) / stepBeats - edgeTolerance)
  const repeatStartIndex = Math.ceil((repeatStartBeat - retriggerBeat) / stepBeats - edgeTolerance)

  for (let stepIndex = start; stepIndex < end; stepIndex += 1) {
    const beat = retriggerBeat + stepIndex * stepBeats
    const step = stepIndex === 0 ? 0 : stepIndex
    const position = ((step % sequence.length) + sequence.length) % sequence.length
    const note = sequence[position]

    if (!note) continue

    if (params.repeats != null && Math.floor(Math.max(0, stepIndex - repeatStartIndex) / sequence.length) >= params.repeats) continue

    const slope = params.velocityEnabled && (params.velocityDecay ?? 0) > 0
      ? Math.min(1, Math.max(0, stepIndex) / (params.velocityDecay ?? 1))
      : 0

    const push = (played: ArpeggiatorHeldNote) => steps.push({
      step, beat: stepBeat, length, pitch: played.pitch, velocity: played.velocity + ((params.velocityTarget ?? 0) - played.velocity) * slope,
    })

    const stepBeat = Math.abs(beat) < edgeTolerance ? 0 : beat

    if (params.pattern === 'chord-trigger') {
      for (const chordNote of sequence) push(chordNote)
    } else if (params.pattern === 'random') {
      const randomNote = sequence[Math.abs(Math.imul(stepIndex + 1, 1_103_515_245) + 12_345) % sequence.length]

      if (randomNote) push(randomNote)
    } else if (params.pattern === 'random-other') {
      // Every cycle is a new permutation, so no note repeats until all the others have played.
      const cycle = Math.floor(stepIndex / sequence.length)
      const order = cycles.get(cycle) ?? seededShuffle(sequence, sequence, cycle)
      cycles.set(cycle, order)
      const otherNote = order[position]

      if (otherNote) push(otherNote)
    } else {
      push(note)
    }
  }

  return steps
}

type ArpeggiatorClipNote = { id?: string; beat: number; length: number; pitch: number; velocity?: number }

export const arpeggiateClipNotes = (
  notes: readonly ArpeggiatorClipNote[],
  params: ArpeggiatorOptions,
  endBeat: number,
  gridOffsetBeats = 0,
  bpm = 120,
): ArpeggiatorClipNote[] => {
  const stepBeats = arpeggiatorStepBeats(params.rate, params.rateMode, params.freeMs, bpm)
  const gridSteps = gridOffsetBeats / stepBeats
  const offset = Math.abs(gridSteps - Math.round(gridSteps)) < edgeTolerance ? Math.round(gridSteps) * stepBeats : gridOffsetBeats

  const starts = notes.filter((note) => note.beat < endBeat).sort((a, b) => a.beat - b.beat)

  const bounds = [...new Set([0, endBeat, ...starts.flatMap((note) => [note.beat, note.beat + note.length])])]
    .filter((beat) => beat >= 0 && beat <= endBeat)
    .sort((a, b) => a - b)

  const active = new Set<ArpeggiatorClipNote>()
  const output: ArpeggiatorClipNote[] = []
  let startIndex = 0

  for (const [index, from] of bounds.entries()) {
    const to = bounds[index + 1]

    while (startIndex < starts.length && starts[startIndex].beat <= from) active.add(starts[startIndex++])

    for (const note of active) if (note.beat + note.length <= from) active.delete(note)

    if (to === undefined || active.size === 0) continue

    const sounding = [...active].sort((a, b) => a.beat - b.beat).map((note) => ({ pitch: note.pitch, velocity: note.velocity ?? 0.9 }))

    const retriggerBeat = params.retrigger === 'note'
      ? from + offset
      : params.retrigger === 'beat'
        ? arpeggiatorRetriggerBeat(from + offset, 'beat', params.interval ?? 1)
        : 0

    const repeatStartBeat = params.retrigger === 'note'
      ? retriggerBeat
      : Math.min(...[...active].map((note) => note.beat + offset))

    for (const [stepIndex, step] of arpeggiatorSteps(sounding, params, from + offset, to + offset, bpm, retriggerBeat, repeatStartBeat).entries()) {
      const beat = step.beat - offset
      const outputBeat = Math.abs(beat) < edgeTolerance ? 0 : beat
      output.push({ id: `arp:${outputBeat}:${stepIndex}`, beat: outputBeat, length: step.length, pitch: step.pitch, velocity: step.velocity })
    }
  }

  return output
}
