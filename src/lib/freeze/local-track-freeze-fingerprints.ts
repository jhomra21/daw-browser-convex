import { clipsFingerprint, lockedInputsFingerprint } from '@daw-browser/control-core'
import { captureLocalExportRenderRowsSnapshot } from '~/lib/export/capture-local-export-render-rows'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { listLocalExternalProcessors } from '~/lib/external-plugins'
import { getLocalAsset } from '~/lib/local-assets'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { FREEZE_RENDER_SETTINGS } from './build-freeze-render-tracks'

/** The plug-ins of a local track as persisted now, in the form a render records them: what a freeze must still match to commit. */
export const readLocalTrackVst3 = async (projectId: string, trackId: string): Promise<TrackFreeze['vst3']> => (await listLocalExternalProcessors(projectId))
  .filter((processor) => processor.targetId === trackId && !processor.bypassed)
  .map((processor) => ({
    instanceId: processor.instanceId,
    pluginId: processor.manifest.identity.classId,
    bundleFingerprint: processor.launchReference?.bundleFingerprint ?? '',
    stateSha256: (processor.state ?? processor.launchReference?.state)?.sha256,
  }))
  .sort((left, right) => left.instanceId.localeCompare(right.instanceId))

export type TrackFreezeFingerprints = { lockedInputsFingerprint: string; clipsFingerprint: string }

// Instrument params name their sample assets as `assetKey` string properties; JSON.stringify escapes quotes, so the pattern cannot match inside a value.
const assetKeysIn = (json: string) => [...json.matchAll(/"assetKey":("(?:[^"\\]|\\.)*")/g)]
  .flatMap(([, literal]) => literal ? [String(JSON.parse(literal))] : [])

/**
 * The two fingerprints of a local track, from its persisted device rows and device automation and from its clips.
 * They are read at the start of a freeze and again before it commits: equal values mean nothing the render baked has changed.
 * `vst3` is the plug-in identity and state the render ran with; a read that passes none compares the rest.
 */
export const readLocalTrackFreezeFingerprints = async (projectId: string, track: RuntimeTrack, vst3: TrackFreeze['vst3'] = []): Promise<TrackFreezeFingerprints> => {
  const rows = await captureLocalExportRenderRowsSnapshot(projectId)
  const { bpm } = rows

  const external = (await listLocalExternalProcessors(projectId))
    .filter((processor) => processor.targetId === track.id)
    .map(({ instanceId, index, bypassed, parameterOverrides }) => ({ instanceId, index, bypassed, parameterOverrides }))
    .sort((left, right) => left.instanceId.localeCompare(right.instanceId))

  const instances = rows.effects.filter((row) => row.targetId === track.id).map(({ effect, instanceId, index, params }) => ({ effect, instanceId, index, params }))

  const sampleAssetHashes = Object.fromEntries(await Promise.all([...new Set(assetKeysIn(JSON.stringify(instances)))].sort().map(async (assetKey) => (
    [assetKey, (await getLocalAsset(projectId, assetKey))?.contentHash ?? ''] as const
  ))))

  return {
    lockedInputsFingerprint: lockedInputsFingerprint({
      track,
      devices: external.length > 0 ? { instances, external } : { instances },
      bpm,
      automationEnvelopes: rows.automationEnvelopes,
      sidechainSources: [],
      sampleAssetHashes,
      vst3,
      render: { sampleRate: FREEZE_RENDER_SETTINGS.sampleRate, tail: { thresholdDbfs: FREEZE_RENDER_SETTINGS.tail.thresholdDbfs, holdSec: FREEZE_RENDER_SETTINGS.tail.holdSec, maximumSec: FREEZE_RENDER_SETTINGS.tail.maximumSec } },
    }),
    clipsFingerprint: clipsFingerprint(track.clips, bpm),
  }
}

/**
 * The fingerprints of a frozen track as they are now, comparable with the ones its freeze stored: the plug-ins are read as persisted
 * now, because the freeze hashed the records of its render. Freeze start and commit compare two reads with each other and pass none.
 */
export const readLocalFrozenTrackFingerprints = async (projectId: string, track: RuntimeTrack): Promise<TrackFreezeFingerprints> => (
  readLocalTrackFreezeFingerprints(projectId, track, await readLocalTrackVst3(projectId, track.id))
)
