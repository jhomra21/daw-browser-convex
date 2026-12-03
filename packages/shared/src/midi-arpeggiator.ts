import type { ArpeggiatorParams } from './effects-params'

const createSeededRandom = (seed: number) => {
  let state = (seed >>> 0) || 1

  return () => {
    state = (state + 0x6D2B79F5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

export const arpeggiatorStepBeats = (rate: ArpeggiatorParams['rate']) => (
  rate === '1/4' ? 1 : rate === '1/8' ? 0.5 : rate === '1/32' ? 0.125 : 0.25
)

export const arpeggiatorParamsEqual = (
  left: ArpeggiatorParams | undefined,
  right: ArpeggiatorParams | undefined,
) => (
  left === right
  || (
    left !== undefined
    && right !== undefined
    && left.enabled === right.enabled
    && left.pattern === right.pattern
    && left.rate === right.rate
    && left.octaves === right.octaves
    && left.gate === right.gate
    && left.hold === right.hold
  )
)

// Held notes are listed in press order. No style reads that order yet, but the live and clip callers already keep it.
export type ArpeggiatorHeldNote = { pitch: number; velocity: number }

export type ArpeggiatorStep = {
  step: number
  beat: number
  length: number
  pitch: number
  velocity: number
}

export const arpeggiatorSequence = (
  held: readonly ArpeggiatorHeldNote[],
  params: Pick<ArpeggiatorParams, 'pattern' | 'octaves'>,
): ArpeggiatorHeldNote[] => {
  const loudest = new Map<number, number>()

  for (const note of held) loudest.set(note.pitch, Math.max(loudest.get(note.pitch) ?? 0, note.velocity))

  const base = [...loudest].map(([pitch, velocity]) => ({ pitch, velocity })).sort((left, right) => left.pitch - right.pitch)
  const octaves = Math.max(1, Math.floor(params.octaves || 1))
  const expanded: ArpeggiatorHeldNote[] = []

  for (let octave = 0; octave < octaves; octave += 1) {
    for (const note of base) expanded.push({ pitch: note.pitch + octave * 12, velocity: note.velocity })
  }

  if (params.pattern === 'up') return expanded

  if (params.pattern === 'down') return expanded.toReversed()

  if (params.pattern === 'updown') return [...expanded, ...expanded.slice(0, -1).toReversed()]

  if (expanded.length > 1) {
    const signature = base.reduce((acc, note, index) => {
      const mixed = (acc ^ ((note.pitch + index * 131) >>> 0)) >>> 0

      return ((mixed << 5) - mixed) >>> 0
    }, 0)

    const random = createSeededRandom(signature || 1)

    for (let index = expanded.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(random() * (index + 1))
      const current = expanded[index]
      const next = expanded[swapIndex]

      if (current === undefined || next === undefined) continue
      expanded[index] = next
      expanded[swapIndex] = current
    }
  }

  return expanded
}

// Step n sits at beat n * stepBeats on the rate grid and plays sequence[n mod length], so the pattern is a function of the
// position alone: a changed held set or a different slice of the range never restarts it. The range is [fromBeat, toBeat);
// the tolerance keeps a step whose beat is a float rounding away from a range edge on the side it belongs to.
const STEP_EDGE_TOLERANCE = 1e-9

export const arpeggiatorSteps = (
  held: readonly ArpeggiatorHeldNote[],
  params: Pick<ArpeggiatorParams, 'pattern' | 'octaves' | 'rate' | 'gate'>,
  fromBeat: number,
  toBeat: number,
): ArpeggiatorStep[] => {
  const sequence = arpeggiatorSequence(held, params)
  const stepBeats = arpeggiatorStepBeats(params.rate)
  const length = stepBeats * Math.max(0, Math.min(1, params.gate))

  if (sequence.length === 0 || length <= 0) return []

  const steps: ArpeggiatorStep[] = []
  const last = Math.ceil(toBeat / stepBeats - STEP_EDGE_TOLERANCE)

  // + 0 turns the -0 that ceil returns just under a step into 0.
  for (let step = Math.ceil(fromBeat / stepBeats - STEP_EDGE_TOLERANCE) + 0; step < last; step += 1) {
    const note = sequence[((step % sequence.length) + sequence.length) % sequence.length]

    if (note === undefined) continue
    steps.push({ step, beat: step * stepBeats, length, pitch: note.pitch, velocity: note.velocity })
  }

  return steps
}

type ArpeggiatorClipNote = { id?: string; beat: number; length: number; pitch: number; velocity?: number }

// The notes sounding between two boundaries form one held set (in start order), and that set is stepped over the span, so
// overlapping and consecutive chords make one arp rather than one per chord. `gridOffsetBeats` is the song beat of the clip
// note axis' beat 0: steps land on the song's rate grid and a clip moved to another beat keeps its pattern position there.
export const arpeggiateClipNotes = (
  notes: readonly ArpeggiatorClipNote[],
  params: Pick<ArpeggiatorParams, 'pattern' | 'octaves' | 'rate' | 'gate'>,
  endBeat: number,
  gridOffsetBeats = 0,
): ArpeggiatorClipNote[] => {
  const stepBeats = arpeggiatorStepBeats(params.rate)
  const gridSteps = gridOffsetBeats / stepBeats
  const offset = Math.abs(gridSteps - Math.round(gridSteps)) < STEP_EDGE_TOLERANCE ? Math.round(gridSteps) * stepBeats : gridOffsetBeats
  const starts = notes.filter((note) => note.beat < endBeat).sort((left, right) => left.beat - right.beat)
  const ends = starts.toSorted((left, right) => (left.beat + left.length) - (right.beat + right.length))

  const bounds = [...new Set([0, endBeat, ...starts.flatMap((note) => [note.beat, note.beat + note.length])])]
    .filter((beat) => beat >= 0 && beat <= endBeat)
    .sort((left, right) => left - right)

  const held = new Set<ArpeggiatorClipNote>()
  const played: ArpeggiatorClipNote[] = []
  let nextStart = 0
  let nextEnd = 0

  for (const [index, from] of bounds.entries()) {
    const to = bounds[index + 1]

    while (nextStart < starts.length && starts[nextStart].beat <= from) held.add(starts[nextStart++])

    while (nextEnd < ends.length && ends[nextEnd].beat + ends[nextEnd].length <= from) held.delete(ends[nextEnd++])

    if (to === undefined || held.size === 0) continue

    const heldNotes = [...held].map((note) => ({ pitch: note.pitch, velocity: note.velocity ?? 0.9 }))

    for (const step of arpeggiatorSteps(heldNotes, params, from + offset, to + offset)) {
      played.push({ id: `arp:${step.step}`, beat: step.beat - offset, length: step.length, pitch: step.pitch, velocity: step.velocity })
    }
  }

  return played
}
