import { DEFAULT_BPM } from '@daw-browser/timeline-core/project-defaults'
import { DELAY_MAX_DELAY_TIME_SEC, normalizeDelayParams, effectiveEqBand, EQ_BANDS_PER_CURVE, type DelayParamsLite, type EqBandType, type EqChannelMode, type EqParamsLite } from '@daw-browser/shared'


// The Web Audio path predates EQ Eight and has no 48 dB slopes, second curve, Output gain or oversampling. It runs the first
// curve as one BiquadFilterNode per enabled band with Scale and Adaptive Q applied, a 48 dB cut as its 12 dB cut, and L/R and
// M/S as Stereo. The portable core is the product path and implements all of it.
const LEGACY_BAND_TYPE: Record<EqBandType, BiquadFilterType> = {
  lowpass: 'lowpass',
  highpass: 'highpass',
  bandpass: 'bandpass',
  lowshelf: 'lowshelf',
  highshelf: 'highshelf',
  peaking: 'peaking',
  notch: 'notch',
  allpass: 'allpass',
  lowpass48: 'lowpass',
  highpass48: 'highpass',
}

export type LegacyEqBand = { id: string; type: BiquadFilterType; frequency: number; gainDb: number; q: number }

export function getLegacyEqBands(params: EqParamsLite): LegacyEqBand[] {
  if (!params.enabled) return []

  return params.bands.slice(0, EQ_BANDS_PER_CURVE).filter((band) => band.enabled).map((band) => {
    const { gainDb, q } = effectiveEqBand(band, params)

    return { id: band.id, type: LEGACY_BAND_TYPE[band.type], frequency: band.frequency, gainDb, q }
  })
}

export function createEqNodes(ctx: BaseAudioContext, params?: EqParamsLite, channels = 2): BiquadFilterNode[] {
  const nodes: BiquadFilterNode[] = []

  if (!params?.enabled) return nodes

  for (const band of getLegacyEqBands(params)) {
    const filter = ctx.createBiquadFilter()
    configureEqNodeChannels(filter, params.channelMode, channels)
    applyEqBandParams(filter, band)
    nodes.push(filter)
  }

  return nodes
}

export function resolveEqChannelCount(mode: EqChannelMode, availableChannels = 2): number {
  if (mode === 'mono') return 1

  return Math.max(1, Math.min(2, availableChannels))
}

type ConfigurableEqNodeChannels = Pick<AudioNode, 'channelCount' | 'channelCountMode' | 'channelInterpretation'>

export function configureEqNodeChannels(node: ConfigurableEqNodeChannels, mode: EqChannelMode, availableChannels = 2) {
  try {
    node.channelCountMode = 'explicit'
    node.channelInterpretation = 'speakers'
    node.channelCount = resolveEqChannelCount(mode, availableChannels)
  } catch {
    // Some browsers may not allow changing channel configuration.
  }
}

export function getEqTopologySignature(params?: EqParamsLite): string {
  if (!params?.enabled) return ''

  const bandsSignature = getLegacyEqBands(params)
    .map((band) => `${band.id}:${band.type}`)
    .join('|')

  return bandsSignature ? `${params.channelMode}|${bandsSignature}` : ''
}

export function applyEqNodeParams(nodes: BiquadFilterNode[], params: EqParamsLite) {
  const bands = getLegacyEqBands(params)

  for (let index = 0; index < nodes.length; index++) {
    applyEqBandParams(nodes[index], bands[index])
  }
}

function applyEqBandParams(filter: BiquadFilterNode, band: LegacyEqBand) {
  filter.type = band.type
  filter.frequency.value = band.frequency
  filter.Q.value = band.q
  filter.gain.value = band.gainDb
}

const DELAY_DIVISION_BEATS = { '1/32': 0.125, '1/16': 0.25, '1/8': 0.5, '1/4': 1, '1/2': 2, '1/1': 4 }

const DELAY_FEEL_SCALE = { straight: 1, dotted: 1.5, triplet: 2 / 3 }

// The longer of the two channels' times, which is how long the first echo takes to leave the delay.
export function resolveDelayTimeSec(params: DelayParamsLite, bpm: number): number {
  const normalized = normalizeDelayParams(params)
  const beatSec = 60 / (Number.isFinite(bpm) && bpm > 0 ? bpm : DEFAULT_BPM)

  const channelSec = (side: 'Left' | 'Right') => {
    const free = normalized[`time${side}Ms`] / 1000

    if (!normalized[`sync${side}`]) return free

    return beatSec * DELAY_DIVISION_BEATS[normalized[`division${side}`]] * DELAY_FEEL_SCALE[normalized[`feel${side}`]]
      * (1 + normalized[`offset${side}Percent`] / 100)
  }

  const left = channelSec('Left')
  const right = normalized.link ? left : channelSec('Right')

  return Math.min(DELAY_MAX_DELAY_TIME_SEC, Math.max(left, right))
}
