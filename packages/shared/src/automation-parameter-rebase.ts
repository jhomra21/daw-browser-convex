import { granularAutomationKey, parseGranularAutomationKey } from './granular-automation'
import { instrumentAutomationKey, parseInstrumentAutomationKey } from './sampler-automation'
import { parseSynthAutomationKey, synthAutomationKey } from './synth-automation'

/** An instrument parameter ID names its track; this names it for another track. Any other parameter ID is returned as it is. */
export const rebaseInstrumentAutomationParameter = (trackId: string, parameterId: string) => {
  const samplerKey = parseInstrumentAutomationKey(parameterId)

  if (samplerKey) return instrumentAutomationKey(trackId, samplerKey.instanceId, samplerKey.parameterId)
  const granularKey = parseGranularAutomationKey(parameterId)

  if (granularKey) return granularAutomationKey(trackId, granularKey.instanceId, granularKey.parameterId)
  const synthKey = parseSynthAutomationKey(parameterId)

  if (synthKey) return synthAutomationKey(trackId, synthKey.instanceId, synthKey.parameterId)

  return parameterId
}
