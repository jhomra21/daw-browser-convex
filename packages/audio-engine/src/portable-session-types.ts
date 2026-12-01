import type {
  AudioCoreDrumRackState,
  AudioCoreGranularState,
  AudioCoreSamplerState,
  AudioCoreSynthState,
} from '../../audio-core-contract/src/index'
import type { AutomationEnvelope } from '@daw-browser/shared'
import type { AudioAssetHandle } from './audio-asset-types'
import type { ExportFx } from './export-types'
import type { ResolvedMixerGraph } from './mixer/types'

export type PortableSynthConfiguration = {
  nodeId: string
  instanceId: string
  state: AudioCoreSynthState
  /** @deprecated Use state; retained as an identity alias for existing callers. */
  values: AudioCoreSynthState
}

export type PortableSessionCompilerInput = {
  mixer: ResolvedMixerGraph
  fx: ExportFx
  automationEnvelopes: readonly AutomationEnvelope[]
  assetRegistry?: PortableAssetRegistryInput
}

/**
 * Engine-owned registration facts. Browser state identifies an asset by its
 * project asset key; only an already-registered portable identity may enter
 * the portable instrument ABI.
 */
export type PortableAssetRegistryEntry = {
  projectAssetId: string
  portableAssetId: string
  projectGeneration: number
  handle: AudioAssetHandle
  decoded: {
    sampleRateHz: number
    channelCount: number
    frameCount: number
  }
}

export type PortableAssetRegistryInput = {
  projectGeneration: number
  assets: readonly PortableAssetRegistryEntry[]
  unavailableProjectAssetIds?: readonly string[]
}

export type PortableSamplerConfiguration = {
  nodeId: string
  instanceId: string
  state: AudioCoreSamplerState
}

export type PortableDrumRackConfiguration = {
  nodeId: string
  instanceId: string
  state: AudioCoreDrumRackState
}

export type PortableGranularConfiguration = {
  nodeId: string
  instanceId: string
  state: AudioCoreGranularState
}
