import {
  getAutomationParameterDescriptor,
  normalizeTrackInstrumentParams,
  parseExternalAutomationParameterId,
  parseGranularAutomationKey,
  parseInstrumentAutomationKey,
  parseSynthAutomationKey,
} from '@daw-browser/shared'
import { planError } from './plan-error'

type PlannerProcessor = {
  instanceId?: string
  target: { master: true } | { trackId: string }
  processor: { kind: string; params?: unknown }
}

export const validateAutomationTarget = (
  action: { parameterId: string },
  target: PlannerProcessor['target'],
  effect: PlannerProcessor | undefined,
  processors: Map<string, PlannerProcessor>,
  actionIndex: number,
) => {
  const descriptor = getAutomationParameterDescriptor(action.parameterId)
    ?? planError(actionIndex, 'validation', 'Unsupported automation parameter.')

  if (!descriptor.targetKinds.includes('master' in target ? 'master' : 'track')) {
    planError(actionIndex, 'validation', 'Unsupported automation parameter.')
  }

  if (descriptor.owner === 'mixer' && effect) {
    planError(actionIndex, 'validation', 'Mixer automation cannot reference an effect instance.')
  }

  const instrumentKey = parseInstrumentAutomationKey(action.parameterId)
  const granularKey = parseGranularAutomationKey(action.parameterId)
  const synthKey = parseSynthAutomationKey(action.parameterId)
  const instrumentAutomation = instrumentKey ?? granularKey ?? synthKey

  if (instrumentAutomation) {
    if ('master' in target || effect) {
      planError(actionIndex, 'validation', 'Instrument automation identity does not match its target.')
    }

    if (instrumentAutomation.trackId !== target.trackId) {
      planError(actionIndex, 'validation', 'Instrument automation identity does not match its target.')
    }

    const instrument = Array.from(processors.values()).find((entry) => (
      'trackId' in entry.target
      && entry.target.trackId === target.trackId
      && entry.processor.kind === 'instrument'
    ))

    const params = instrument ? normalizeTrackInstrumentParams(instrument.processor.params) : undefined
    const kind = granularKey ? 'granular' : synthKey ? 'synth' : 'sampler'

    if (!params || params.instanceId !== instrumentAutomation.instanceId || params.kind !== kind) {
      planError(actionIndex, 'validation', 'Instrument automation instance does not belong to this track.')
    }

    return descriptor
  }

  if (descriptor.owner !== 'mixer') {
    const requiredEffect = effect
      ?? planError(actionIndex, 'validation', 'Effect automation requires an effect instance.')

    const externalParameter = descriptor.owner === 'external'
      ? parseExternalAutomationParameterId(action.parameterId)
      : undefined

    if (
      requiredEffect.processor.kind !== (descriptor.owner === 'external' ? 'external-vst3' : descriptor.owner)
      || (descriptor.owner === 'external' && externalParameter?.instanceId !== requiredEffect.instanceId)
    ) {
      planError(actionIndex, 'validation', 'Automation effect instance does not belong to this target.')
    }
  }

  return descriptor
}
