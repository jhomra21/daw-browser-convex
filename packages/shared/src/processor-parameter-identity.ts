import { parseEqBandParameterId, parseExternalAutomationParameterId } from './automation-parameters'
import { normalizeEqParams } from './effects-params'
import { isJsonObject, type JsonValue } from './json-value'

// Whether a processor still has the exact parameter an automation ID names: a VST3 parameter it lists and lets be written, or an EQ
// band it still holds. Every other parameter ID is fixed by the processor's kind.
export const processorHasParameter = (processor: { params: JsonValue }, parameterId: string): boolean => {
  const { params } = processor
  const external = parseExternalAutomationParameterId(parameterId)

  if (external) {
    return isJsonObject(params)
      && Array.isArray(params.parameters)
      && params.parameters.some((entry) => isJsonObject(entry) && entry.id === external.parameterId && entry.readOnly === false)
  }

  const band = parseEqBandParameterId(parameterId)

  return !band || isJsonObject(params) && normalizeEqParams(params).bands.some((entry) => entry.id === band.bandId)
}
