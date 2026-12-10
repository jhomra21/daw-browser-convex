import { normalizeCompressorParams, serializeCompressorParams, type CompressorParamsLite } from '@daw-browser/shared'
import { applyCompressorNodeChainParams, createCompressorNodeChain, disconnectCompressorChain, type CompressorNodeChain } from './chain'

export type CompressorChainState = {
  chain: () => CompressorNodeChain | null
  // `unavailable` is present only when the params ask for a compressor and none is running: no chain could be built
  // ('absent'), or the chain that ran failed and its replacement could not be built ('faulted').
  set: (ctx: BaseAudioContext, params: CompressorParamsLite) => Promise<{ changed: boolean; requiresRoutingRebuild: boolean; unavailable?: 'absent' | 'faulted' }>
  isIdle: () => boolean
  close: () => void
}

export function createCompressorChainState(
  createChain: (ctx: BaseAudioContext, params: CompressorParamsLite) => Promise<CompressorNodeChain> = createCompressorNodeChain,
): CompressorChainState {
  let compressor: CompressorNodeChain | null = null
  let signature: string | null = null
  let enabled: boolean | null = null
  let token = 0
  let pendingSets = 0

  const set: CompressorChainState['set'] = async (ctx, params) => {
    pendingSets++

    try {
      const normalized = normalizeCompressorParams(params)

      const report = (result: { changed: boolean; requiresRoutingRebuild: boolean }): Awaited<ReturnType<CompressorChainState['set']>> => {
        if (!normalized.enabled || compressor?.state === 'active') return result

        return { ...result, unavailable: compressor ? 'faulted' : 'absent' }
      }

      const nextSignature = serializeCompressorParams(normalized)
      // Every request outdates the construction an earlier one still awaits, an equal one that returns early included.
      const currentToken = ++token
      const wasFaulted = compressor?.state === 'faulted'

      if (!wasFaulted && signature === nextSignature) return report({ changed: false, requiresRoutingRebuild: false })

      if (wasFaulted) signature = null
      const requiresRoutingRebuild = wasFaulted || (enabled !== normalized.enabled && (enabled !== null || normalized.enabled))

      if (!normalized.enabled) {
        if (compressor) {
          disconnectCompressorChain(compressor)
          compressor = null
        }

        signature = nextSignature
        enabled = false

        return report({ changed: true, requiresRoutingRebuild })
      }

      if (!compressor || wasFaulted) {
        const previous = compressor
        const next = await createChain(ctx, normalized).catch(() => null)

        if (!next) {
          return report({ changed: false, requiresRoutingRebuild: false })
        }

        if (currentToken !== token) {
          disconnectCompressorChain(next)

          return report({ changed: false, requiresRoutingRebuild: false })
        }

        compressor = next

        if (previous) disconnectCompressorChain(previous)
      } else {
        applyCompressorNodeChainParams(compressor, normalized)
      }

      signature = nextSignature
      enabled = true

      return report({ changed: true, requiresRoutingRebuild })
    } finally {
      pendingSets--
    }
  }

  return {
    chain: () => compressor,
    set,
    isIdle: () => pendingSets === 0 && !compressor,
    close: () => {
      token++
      signature = null
      enabled = null

      if (compressor) {
        disconnectCompressorChain(compressor)
        compressor = null
      }
    },
  }
}
