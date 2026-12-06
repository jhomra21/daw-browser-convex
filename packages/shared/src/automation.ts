import { isJsonObject, type JsonValue } from './json-value'

export type AutomationInterpolation = 'linear' | 'hold'

export type AutomationTargetKind = 'track' | 'master'

export type AutomationPoint = {
  id: string
  timeSec: number
  value: number
  interpolation: AutomationInterpolation
}

export const retempoAutomationPoints = (
  points: readonly AutomationPoint[],
  oldBpm: number,
  newBpm: number,
): AutomationPoint[] => points.map((point) => ({
  ...point,
  timeSec: oldBpm === newBpm
    ? point.timeSec
    : Math.round(point.timeSec * oldBpm / 60 * 1e9) / 1e9 * 60 / newBpm,
}))

export type AutomationTarget =
  | { kind: 'track'; trackId: string; effectInstanceId?: string }
  | { kind: 'master'; effectInstanceId?: string }

export const createAutomationTarget = (
  owner: AutomationTarget,
  effectInstanceId?: string,
): AutomationTarget => {
  if (owner.kind === 'track') {
    return effectInstanceId === undefined
      ? { kind: 'track', trackId: owner.trackId }
      : { kind: 'track', trackId: owner.trackId, effectInstanceId }
  }

  return effectInstanceId === undefined
    ? { kind: 'master' }
    : { kind: 'master', effectInstanceId }
}

export type AutomationEnvelope = {
  id: string
  projectId: string
  target: AutomationTarget
  targetKey: string
  parameterId: string
  enabled: boolean
  points: AutomationPoint[]
  updatedAt: number
}

export type AutomationEnvelopeRow = {
  _id: string
  projectId: string
  targetKind: AutomationTargetKind
  trackId?: string
  effectInstanceId?: string
  targetKey?: string
  parameterId: string
  enabled: boolean
  points: AutomationPoint[]
  updatedAt: number
}

const AUTOMATION_TARGET_KEY_V2_PREFIX = 'automation:v2:'

export const automationTargetKey = (target: AutomationTarget, parameterId: string): string => (
  `${AUTOMATION_TARGET_KEY_V2_PREFIX}${JSON.stringify([
    target.kind,
    target.kind === 'track' ? target.trackId : null,
    target.effectInstanceId ?? null,
    parameterId,
  ])}`
)

/**
 * Lanes saved for parameters a later release removed. A stored lane is never rewritten on read, so readers drop it:
 * its id is in no descriptor, so no processor exposes it and a portable session that scheduled it would be refused.
 * Gate Lookahead (gate.lookaheadMs) was automatable until lookahead became a stepped button; the Compressor and
 * Limiter lookahead were never automation parameters, so no lane of theirs can exist. The Delay Low Cut and High Cut
 * (delay.lowCutHz, delay.highCutHz) went with the band-pass filter, whose Frequency and Width are new parameters.
 */
const RETIRED_AUTOMATION_PARAMETER_IDS: ReadonlySet<string> = new Set(['gate.lookaheadMs', 'delay.lowCutHz', 'delay.highCutHz'])

export const automationEnvelopeFromRow = (
  row: AutomationEnvelopeRow,
): AutomationEnvelope | null => {
  const effectInstanceId = row.effectInstanceId

  if (
    (effectInstanceId !== undefined && effectInstanceId.length === 0)
    || RETIRED_AUTOMATION_PARAMETER_IDS.has(row.parameterId)
  ) return null

  const target: AutomationTarget | null = row.targetKind === 'master'
    ? createAutomationTarget({ kind: 'master' }, effectInstanceId)
    : row.trackId
      ? createAutomationTarget({ kind: 'track', trackId: row.trackId }, effectInstanceId)
      : null

  if (!target) return null

  return {
    id: row._id,
    projectId: row.projectId,
    target,
    targetKey: automationTargetKey(target, row.parameterId),
    parameterId: row.parameterId,
    enabled: row.enabled,
    points: row.points,
    updatedAt: row.updatedAt,
  }
}

export const automationTargetMatchesEffectInstance = (
  target: JsonValue,
  effectInstanceId: string,
): boolean => {
  return isJsonObject(target) && target.effectInstanceId === effectInstanceId
}

export const isAutomationInterpolation = (value: JsonValue | undefined): value is AutomationInterpolation => (
  value === 'linear' || value === 'hold'
)

export const automationEnvelopeValueRange = (
  envelope: AutomationEnvelope | undefined,
  bounds?: { min: number; max: number },
): { min: number; max: number } | undefined => {
  if (!envelope || envelope.points.length === 0) return undefined
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  for (const point of envelope.points) {
    min = Math.min(min, point.value)
    max = Math.max(max, point.value)
  }

  if (!bounds) return { min, max }

  return {
    min: Math.max(bounds.min, Math.min(bounds.max, min)),
    max: Math.max(bounds.min, Math.min(bounds.max, max)),
  }
}

export const automationTargetKeysForManualOverride = (
  current: ReadonlySet<string>,
  targetKey: string,
): Set<string> => {
  if (current.has(targetKey)) return new Set(current)

  return new Set([...current, targetKey])
}

export const automationTargetKeysAfterReEnable = (
  current: ReadonlySet<string>,
  targetKeys: Iterable<string>,
): Set<string> => {
  const next = new Set(current)

  for (const targetKey of targetKeys) next.delete(targetKey)

  return next
}

export const filterAutomationEnvelopesForScheduling = (
  envelopes: AutomationEnvelope[],
  overriddenTargetKeys: ReadonlySet<string>,
): AutomationEnvelope[] => (
  overriddenTargetKeys.size === 0
    ? envelopes
    : envelopes.filter((envelope) => !overriddenTargetKeys.has(envelope.targetKey))
)
