import { clipsFingerprint, lockedInputsFingerprint } from '@daw-browser/control-core'
import { captureLocalExportRenderRowsSnapshot } from '~/lib/export/capture-local-export-render-rows'
import { getLocalAsset } from '~/lib/local-assets'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { FREEZE_RENDER_SETTINGS } from './build-freeze-render-tracks'

export type TrackFreezeFingerprints = { lockedInputsFingerprint: string; clipsFingerprint: string }

// Instrument params name their sample assets as `assetKey` string properties; JSON.stringify escapes quotes, so the pattern cannot match inside a value.
const assetKeysIn = (json: string) => [...json.matchAll(/"assetKey":("(?:[^"\\]|\\.)*")/g)]
  .flatMap(([, literal]) => literal ? [String(JSON.parse(literal))] : [])

/**
 * The two fingerprints of a local track, from its persisted device rows and device automation and from its clips.
 * They are read at the start of a freeze and again before it commits: equal values mean nothing the render baked has changed.
 */
export const readLocalTrackFreezeFingerprints = async (projectId: string, track: RuntimeTrack): Promise<TrackFreezeFingerprints> => {
  const rows = await captureLocalExportRenderRowsSnapshot(projectId)
  const instances = rows.effects.filter((row) => row.targetId === track.id).map(({ effect, instanceId, index, params }) => ({ effect, instanceId, index, params }))

  const sampleAssetHashes = Object.fromEntries(await Promise.all([...new Set(assetKeysIn(JSON.stringify(instances)))].sort().map(async (assetKey) => (
    [assetKey, (await getLocalAsset(projectId, assetKey))?.contentHash ?? ''] as const
  ))))

  return {
    lockedInputsFingerprint: lockedInputsFingerprint({
      track,
      devices: { instances },
      automationEnvelopes: rows.automationEnvelopes,
      sidechainSources: [],
      sampleAssetHashes,
      vst3: [],
      render: { sampleRate: FREEZE_RENDER_SETTINGS.sampleRate, tail: { thresholdDbfs: FREEZE_RENDER_SETTINGS.tail.thresholdDbfs, holdSec: FREEZE_RENDER_SETTINGS.tail.holdSec, maximumSec: FREEZE_RENDER_SETTINGS.tail.maximumSec } },
    }),
    clipsFingerprint: clipsFingerprint(track.clips),
  }
}
