import {
  automationRatioToValue,
  automationTargetKey,
  automationValueToRatio,
  createAutomationTarget,
  getAutomationParameterDescriptor,
  midiMappingOutputRatio,
  mixerCoreParameterId,
  parseExternalAutomationParameterId,
  type AutomationParameterDescriptor,
  type ProjectMidiMapping,
} from '@daw-browser/shared'
import { instrumentLane, instrumentLaneOwner } from '@daw-browser/audio-engine/instrument-automation'
import { mixerLiveInstanceId } from '~/lib/live-processor-control'

// A mapped parameter as the live parameter path names it: the same instance and parameter a knob's edit carries.
export type MappedParameter = {
  instanceId: string
  parameterId: string
  descriptor: AutomationParameterDescriptor
  // From the parameter's automation unit to the unit its live event carries.
  toLive: (value: number) => number
  // Set for a VST3 parameter, which the host's own parameter queue moves by its numeric ID rather than the session's lane.
  vstParameterId?: number
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const unchanged = (value: number) => value

// Undefined for a target no engine can move: a fader or instrument other than the ones it plays, an effect the mapping does
// not name, or a VST3 parameter of another processor than the mapping names. The caller decides what that means; nothing
// here guesses a replacement. A VST3 parameter resolves for every caller; only the desktop engine has a queue to move it.
export const resolveMappedParameter = (target: ProjectMidiMapping['target']): MappedParameter | undefined => {
  const descriptor = getAutomationParameterDescriptor(target.parameterId)

  if (!descriptor) return undefined

  if (descriptor.owner === 'external') {
    const external = parseExternalAutomationParameterId(target.parameterId)

    return external && external.instanceId === target.processorInstanceId
      ? { instanceId: external.instanceId, parameterId: target.parameterId, descriptor, toLive: unchanged, vstParameterId: external.parameterId }
      : undefined
  }

  if (descriptor.owner === 'mixer') {
    const parameterId = mixerCoreParameterId(descriptor.id)

    return parameterId && target.processorInstanceId === undefined && descriptor.targetKinds.includes('master' in target ? 'master' : 'track')
      ? { instanceId: mixerLiveInstanceId('master' in target ? 'master' : target.trackId), parameterId, descriptor, toLive: unchanged }
      : undefined
  }

  const owner = instrumentLaneOwner(target.parameterId)

  if (owner) {
    const lane = 'trackId' in target && target.trackId === owner.trackId ? instrumentLane(owner) : undefined

    return lane && {
      instanceId: owner.instanceId,
      parameterId: lane.id,
      descriptor,
      toLive: (value) => clamp(lane.convert(value), lane.min, lane.max),
    }
  }

  return target.processorInstanceId === undefined
    ? undefined
    : { instanceId: target.processorInstanceId, parameterId: target.parameterId, descriptor, toLive: unchanged }
}

// The automation target key of the parameter: the one a lane of automation for it is stored and overridden under.
export const mappedAutomationTargetKey = (target: ProjectMidiMapping['target']) => automationTargetKey(
  createAutomationTarget('master' in target ? { kind: 'master' } : { kind: 'track', trackId: target.trackId }, target.processorInstanceId),
  target.parameterId,
)

// The output range is in the parameter's own unit; a controller sweeps it along the parameter's scale, so a Hz range is
// swept the way its knob is.
export const sweptValue = (
  mapping: Pick<ProjectMidiMapping, 'outputMin' | 'outputMax'>,
  parameter: MappedParameter,
  inputRatio: number,
) => {
  const { descriptor } = parameter

  const value = descriptor.scale === 'log'
    ? automationRatioToValue(descriptor, midiMappingOutputRatio({
      outputMin: automationValueToRatio(descriptor, mapping.outputMin),
      outputMax: automationValueToRatio(descriptor, mapping.outputMax),
    }, inputRatio))
    : midiMappingOutputRatio(mapping, inputRatio)

  return clamp(value, descriptor.min, descriptor.max)
}

export const toggledValue = (
  mapping: Pick<ProjectMidiMapping, 'outputMin' | 'outputMax'>,
  parameter: MappedParameter,
  high: boolean,
) => clamp(high ? mapping.outputMax : mapping.outputMin, parameter.descriptor.min, parameter.descriptor.max)
