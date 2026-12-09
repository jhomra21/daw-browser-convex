import { normalizeCompressorParams, type CompressorParamsLite } from '@daw-browser/shared'
import { loadWorkletModule } from '../worklet-loader'
import { compressorWorklet, resolveWorkletModuleUrl } from '../worklet-manifest'

export async function ensureCompressorWorklet(ctx: BaseAudioContext): Promise<void> {
  await loadWorkletModule(ctx, resolveWorkletModuleUrl(compressorWorklet.modulePath))
}

export function postCompressorParams(node: AudioWorkletNode, params: CompressorParamsLite) {
  node.port.postMessage({ type: 'params', params: normalizeCompressorParams(params) })
}
