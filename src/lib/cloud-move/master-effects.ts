import {
  AUDIO_EFFECT_PARAMS_VERSION,
  buildEffectParamsOperation,
  normalizeAudioEffectRow,
  type AudioEffectKind,
  type JsonValue,
} from '@daw-browser/shared'
import { convexApi } from '~/lib/convex'
import type { CloudMoveConvex } from './execute'

type MasterEffect = { instanceId: string; kind: AudioEffectKind; params: JsonValue }

/** Writes one master effect through the master writer of its kind (the master has no restore-chain writer). */
const writeMasterEffect = (convex: CloudMoveConvex, projectId: string, effect: MasterEffect) => {
  const paramsVersion = AUDIO_EFFECT_PARAMS_VERSION[effect.kind]
  const { instanceId } = effect
  const operation = buildEffectParamsOperation(normalizeAudioEffectRow(effect.kind, effect.params), instanceId, undefined, paramsVersion)

  switch (operation.kind) {
    case 'effects.setMasterEqParams':
      return convex.mutation(convexApi.effects.serverSetMasterEqParams, { projectId, ...operation.payload })
    case 'effects.setMasterUtilityParams':
      return convex.mutation(convexApi.effects.serverSetMasterProcessorParams, { projectId, effect: 'utility', ...operation.payload })
    case 'effects.setMasterGateParams':
      return convex.mutation(convexApi.effects.serverSetMasterProcessorParams, { projectId, effect: 'gate', ...operation.payload })
    case 'effects.setMasterLimiterParams':
      return convex.mutation(convexApi.effects.serverSetMasterProcessorParams, { projectId, effect: 'limiter', ...operation.payload })
    case 'effects.setMasterSpectralParams':
      return convex.mutation(convexApi.effects.serverSetMasterProcessorParams, { projectId, effect: 'spectral', ...operation.payload })
    case 'effects.setMasterModulationParams':
      return convex.mutation(convexApi.effects.serverSetMasterModulationParams, { projectId, ...operation.payload })
    case 'effects.setMasterReverbParams':
      return convex.mutation(convexApi.effects.serverSetMasterReverbParams, { projectId, ...operation.payload })
    case 'effects.setMasterCompressorParams':
      return convex.mutation(convexApi.effects.serverSetMasterCompressorParams, { projectId, ...operation.payload })
    case 'effects.setMasterSaturatorParams':
      return convex.mutation(convexApi.effects.serverSetMasterSaturatorParams, { projectId, ...operation.payload })
    case 'effects.setMasterDelayParams':
      return convex.mutation(convexApi.effects.serverSetMasterDelayParams, { projectId, ...operation.payload })
    default:
      throw new Error(`${effect.kind} is not a master effect.`)
  }
}

/** The master chain: every effect upserted by its instance id, then the chain order. Both converge, so a repeat changes nothing. */
export const writeMasterChain = async (convex: CloudMoveConvex, projectId: string, chain: readonly MasterEffect[]) => {
  for (const effect of chain) await writeMasterEffect(convex, projectId, effect)

  await convex.mutation(convexApi.effects.serverReorderAudioEffects, {
    projectId,
    targetType: 'master',
    order: chain.map((effect) => ({ id: effect.instanceId, kind: effect.kind })),
  })
}
