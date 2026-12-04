import { uploadAudioFile } from '~/lib/resumable-audio-uploader'
import type { CloudMoveUpload } from './execute'

/** The move's upload port for the app: the step key is both the idempotency key and the asset key, so a retry lands on the same cloud asset. */
export const uploadMovedAsset: CloudMoveUpload = async ({ projectId, idempotencyKey, asset, file }) => {
  const { assetKey } = await uploadAudioFile({
    projectId,
    idempotencyKey,
    assetKey: idempotencyKey,
    file,
    durationSec: asset.durationSec,
    assetKind: asset.sourceKind === 'freeze' ? 'freeze' : undefined,
  })

  return { assetKey }
}
