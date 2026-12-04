import { preflightCloudMove, type CloudMoveRows } from './plan'
import type { CloudMoveSummary } from './view'

/** What the confirm dialog shows: the blockers, and the audio the move uploads again (cloud samples are keyed per project). */
export const summarizeCloudMove = (rows: CloudMoveRows): CloudMoveSummary => {
  const uploads = rows.assets.filter((asset) => !asset.missing)

  return {
    blockers: preflightCloudMove(rows).blockers,
    uploadBytes: uploads.reduce((total, asset) => total + asset.sizeBytes, 0),
    assetCount: uploads.length,
  }
}
