import {
  isJsonNumber,
  isJsonObject,
  isJsonString,
  isModulationGroupKind,
  isSidechainCapableKind,
  OWNED_PROCESSOR_PARAMETER_IDS,
  type JsonValue,
  type OwnedProcessorKind,
  type SpectralParams,
} from '@daw-browser/shared'
import { loadWorkletModule } from '../worklet-loader'
import { autoFilterWorklet, gateWorklet, limiterWorklet, loFiWorklet, modulationWorklet, resolveWorkletModuleUrl, spectralWorklet, utilityWorklet } from '../worklet-manifest'
import { disconnectAudioNodes } from './chain'
import { normalizeOwnedProcessorAudioState, ownedProcessorAudioParamValuesFromState } from './owned-processor-audio-descriptors'

export type StaticWorkletKind = OwnedProcessorKind

export type StaticWorkletNodeChain = {
  kind: StaticWorkletKind
  state: 'active' | 'faulted' | 'closed'
  node: AudioWorkletNode
  fault: Error | null
  revision: number
  normalizedState?: object
  normalizedStateKey?: string
  spectralTopology?: { fftSize: number; overlap: number }
}

const manifest = (kind: StaticWorkletKind) => kind === 'utility' ? utilityWorklet : kind === 'autofilter' ? autoFilterWorklet : kind === 'gate' ? gateWorklet : kind === 'limiter' ? limiterWorklet : kind === 'lofi' ? loFiWorklet : kind === 'spectral' ? spectralWorklet : modulationWorklet

type StaticWorkletParams = Parameters<typeof normalizeOwnedProcessorAudioState>[1]

type NormalizedOwnedState = ReturnType<typeof normalizeOwnedProcessorAudioState>

const isSpectralState = (state: NormalizedOwnedState): state is NormalizedOwnedState & SpectralParams =>
  'fftSize' in state && 'overlap' in state

export async function createStaticWorkletNodeChain(
  ctx: BaseAudioContext,
  kind: StaticWorkletKind,
  params: StaticWorkletParams,
  onFault?: (code: string) => void,
): Promise<StaticWorkletNodeChain> {
  const asset = manifest(kind)
  await loadWorkletModule(ctx, resolveWorkletModuleUrl(asset.modulePath))
  const normalizedState = normalizeOwnedProcessorAudioState(kind, params)
  const spectralState = kind === 'spectral' && isSpectralState(normalizedState) ? normalizedState : undefined
  const fftSize = spectralState?.fftSize
  const overlap = spectralState?.overlap

  const node = new AudioWorkletNode(ctx, asset.processorName, {
    numberOfInputs: isSidechainCapableKind(kind) ? 2 : 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: isModulationGroupKind(kind)
      ? { processorKind: kind }
      : kind === 'spectral'
        ? {
            fftSize,
            overlap,
          }
        : undefined,
  })

  const chain: StaticWorkletNodeChain = {
    kind,
    state: 'active',
    node,
    fault: null,
    revision: 0,
  }

  node.port.onmessage = (event) => {
    const fault = readStaticWorkletFault(event.data)

    if (fault && chain.state === 'active') {
      chain.state = 'faulted'
      chain.fault = new Error(`${kind} processor protocol fault: ${fault}`)
      onFault?.(fault)
    }
  }

  node.onprocessorerror = () => {
    if (chain.state !== 'active') return
    chain.state = 'faulted'
    chain.fault = new Error(`${kind} processor failed during runtime processing.`)
    onFault?.('processor-error')
  }

  applyStaticWorkletNodeParams(chain, params)

  return chain
}

export function applyStaticWorkletNodeParams(
  chain: StaticWorkletNodeChain,
  params: StaticWorkletParams,
) {
  const normalizedState = normalizeOwnedProcessorAudioState(chain.kind, params)
  const stateKey = JSON.stringify(normalizedState)

  if (chain.normalizedStateKey === stateKey) return
  chain.normalizedState = undefined
  chain.normalizedStateKey = undefined

  if (chain.kind === 'spectral' && isSpectralState(normalizedState)) {
    const fftSize = normalizedState.fftSize
    const overlap = normalizedState.overlap

    if (chain.spectralTopology?.fftSize !== fftSize || chain.spectralTopology?.overlap !== overlap) {
      chain.node.port.postMessage({ type: 'reconfigure', version: 1, fftSize, overlap })
      chain.spectralTopology = { fftSize, overlap }
    }
  }

  chain.revision += 1
  chain.node.port.postMessage({
    type: 'configure',
    version: 1,
    revision: chain.revision,
    processorKind: isModulationGroupKind(chain.kind) ? chain.kind : undefined,
    state: normalizedState,
  })

  for (const { parameterId, value } of ownedProcessorAudioParamValuesFromState(chain.kind, normalizedState)) {
    const param = chain.node.parameters.get(parameterId)

    if (param && isJsonNumber(value)) param.value = value
  }

  chain.normalizedState = normalizedState
  chain.normalizedStateKey = stateKey
}

export function disconnectStaticWorkletNodeChain(chain: StaticWorkletNodeChain) {
  if (chain.state === 'closed') return
  chain.state = 'closed'
  chain.normalizedState = undefined
  chain.normalizedStateKey = undefined
  chain.spectralTopology = undefined
  chain.node.port.onmessage = null
  chain.node.onprocessorerror = null

  try { chain.node.port.postMessage({ type: 'release', version: 1 }) } catch {}

  try { chain.node.port.close() } catch {}

  disconnectAudioNodes([chain.node])
}

function readStaticWorkletFault(data: JsonValue): string | null {
  if (!isJsonObject(data) || data.type !== 'fault') return null

  if (data.version !== 1 || !isJsonString(data.code) || data.code.length === 0) {
    return 'malformed-fault'
  }

  return data.code
}

export const resolveStaticWorkletAutomationBinding = (
  chain: StaticWorkletNodeChain | undefined,
  parameterId: string,
) => {
  if (!chain || !OWNED_PROCESSOR_PARAMETER_IDS[chain.kind].some((id) => id === parameterId)) return []
  const param = chain.node.parameters.get(parameterId)

  return param ? [{ param, valueToAudioValue: (value: number) => value }] : []
}
