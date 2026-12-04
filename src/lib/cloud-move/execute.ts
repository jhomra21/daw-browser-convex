import { projectSnapshotSchemaV2 } from '@daw-browser/control'
import { convexApi, type convexClient } from '~/lib/convex'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { createLocalControlService } from '~/lib/local-control/local-control-service'
import { exportLocalProjectRows, openLocalProjectDb, type LocalProjectAssetRow } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import {
  beginCloudMove,
  cloudMoveDoneRow,
  cloudMoveMapRow,
  cloudMoveStateRow,
  type CloudMoveMappedKind,
  readCloudMoveMap,
  readCloudMoveState,
  unfinishedCloudMoveKeys,
} from './journal'
import { planCloudMove, preflightCloudMove, type CloudMoveBlocker, type CloudMoveStep } from './plan'
import { runCloudMoveStep } from './steps'
import { compareCloudMoveSnapshots, type CloudMoveDifference, type CloudMoveIds } from './verify'

export type CloudMoveConvex = typeof convexClient

/** Sends one audio file to the cloud project under a key that is stable across retries, and answers with its cloud asset key. */
export type CloudMoveUpload = (input: {
  projectId: string
  idempotencyKey: string
  asset: LocalProjectAssetRow
  file: File
}) => Promise<{ assetKey: string }>

export class CloudMoveBlockedError extends Error {
  constructor(readonly blockers: CloudMoveBlocker[]) {
    super('The project cannot move to the cloud yet.')
    this.name = 'CloudMoveBlockedError'
  }
}

export class CloudMoveVerifyError extends Error {
  constructor(readonly differences: CloudMoveDifference[]) {
    super(`The cloud project differs from the local project in: ${differences.map((difference) => difference.section).join(', ')}.`)
    this.name = 'CloudMoveVerifyError'
  }
}

const localSnapshot = async (projectId: string) => projectSnapshotSchemaV2.parse(
  await createLocalControlService({ actor: { subject: 'local:00000000-0000-4000-8000-000000000000' } }).snapshotV2({ projectId }),
)

/**
 * Moves a local project into a new cloud project, phase by phase. The local project is only read; the journal and the id map are
 * the only local rows it writes. A failed run leaves the journal where it stopped, and the next call continues from there:
 * every step either carries its operation key, or reads the cloud first, or writes a value the cloud already holds unchanged.
 */
export const runCloudMove = async (input: {
  projectId: string
  name: string
  convex: CloudMoveConvex
  upload: CloudMoveUpload
  createCloudId: () => string
  /** Called as each phase starts, with its number (0-10). */
  onPhase?: (phase: number) => void
}) => {
  const { projectId, convex } = input
  const rows = await exportLocalProjectRows(projectId)
  const { blockers } = preflightCloudMove(rows)

  if (blockers.length > 0) throw new CloudMoveBlockedError(blockers)

  const db = await openLocalProjectDb(projectId)
  const state = beginCloudMove(rows.syncState, { name: input.name, now: Date.now(), createCloudId: input.createCloudId })
  const { cloudProjectId } = state
  const steps = planCloudMove({ cloudProjectId, rows })
  const local = await localSnapshot(projectId)

  const ids = {
    tracks: readCloudMoveMap(rows.syncState, 'track'),
    clips: readCloudMoveMap(rows.syncState, 'clip'),
    assets: readCloudMoveMap(rows.syncState, 'asset'),
  }

  await db.put('syncState', cloudMoveStateRow(state, Date.now()))

  // An asset is skipped only when the cloud project lists it. A mapping row alone can belong to an earlier backup or a cancelled move.
  // Freeze assets are not listed in a snapshot, so they always go to the upload, which answers the same asset for the same key.
  let cloudAssetIds: Promise<Set<string>> | undefined

  const listedInCloud = async (assetKey: string) => {
    cloudAssetIds ??= createProjectControlClient({ projectId: cloudProjectId, convexClient: convex, convexApi }).snapshotV2()
      .then((snapshot) => new Set(snapshot.assets.map((asset) => asset.id)))

    return (await cloudAssetIds).has(assetKey)
  }

  const mapped = async (kind: CloudMoveMappedKind, localId: string, cloudId: string) => {
    ({ track: ids.tracks, clip: ids.clips, asset: ids.assets })[kind].set(localId, cloudId)
    await db.put('syncState', cloudMoveMapRow(kind, { localId, cloudId }, Date.now()))
  }

  const uploadAsset = async (step: CloudMoveStep) => {
    const assetId = step.localId ?? ''
    const asset = rows.assets.find((candidate) => candidate.id === assetId)
    const known = ids.assets.get(assetId)

    if (!asset) throw new Error(`The local project has no asset ${assetId}.`)

    if (asset.sourceKind !== 'freeze' && known !== undefined && await listedInCloud(known)) return

    const bytes = await readLocalAssetBytes(projectId, assetId)

    if (bytes.status !== 'ready') throw new Error(`The audio file of ${asset.name} cannot be read.`)
    // The stored file is named after its storage path; the route names the cloud asset after the file it receives.
    const file = new File([bytes.file], asset.name, { type: asset.mimeType })
    const { assetKey } = await input.upload({ projectId: cloudProjectId, idempotencyKey: step.operationId, asset, file })

    await mapped('asset', assetId, assetKey)
  }

  const context = { convex, name: state.name, local, cloudProjectId, ids, steps, mapped, uploadAsset }
  const last = steps.reduce((phase, step) => Math.max(phase, step.phase), 0)

  for (let phase = state.phase; phase <= last; phase += 1) {
    input.onPhase?.(phase)

    for (const step of steps.filter((candidate) => candidate.phase === phase)) {
      if (step.kind === 'verify') await verify(context)
      else await runCloudMoveStep(context, step)
    }

    await db.put('syncState', cloudMoveStateRow({ ...state, phase: phase + 1 }, Date.now()))
  }

  // The verify passed: the project may now be listed and shared.
  await convex.mutation(convexApi.projects.finishImport, { projectId: cloudProjectId })

  const tx = db.transaction('syncState', 'readwrite')
  await Promise.all(unfinishedCloudMoveKeys(await tx.store.getAll()).map((key) => tx.store.delete(key)))
  await tx.store.put(cloudMoveDoneRow({ cloudProjectId, movedAt: Date.now() }, Date.now()))
  await tx.done

  return { cloudProjectId, ids: ids satisfies CloudMoveIds }

  async function verify(verifyContext: typeof context) {
    const cloud = await createProjectControlClient({ projectId: cloudProjectId, convexClient: verifyContext.convex, convexApi }).snapshotV2()
    const differences = compareCloudMoveSnapshots({ local: await localSnapshot(projectId), cloud, ids })

    if (differences.length > 0) throw new CloudMoveVerifyError(differences)
  }
}

/**
 * Abandons an unfinished move: deletes the cloud project the way the dashboard does (the app's DELETE /api/cloud-projects/:id, which
 * also drains its R2 files) and clears the journal. At phase 0 the cloud project may not exist yet, so there is nothing to delete.
 */
export const cancelCloudMove = async (input: { projectId: string; deleteCloudProject: (cloudProjectId: string) => Promise<void> }) => {
  const db = await openLocalProjectDb(input.projectId)
  const rows = await db.getAll('syncState')
  const state = readCloudMoveState(rows)

  if (state && state.phase > 0) await input.deleteCloudProject(state.cloudProjectId)

  const tx = db.transaction('syncState', 'readwrite')
  await Promise.all(unfinishedCloudMoveKeys(rows).map((key) => tx.store.delete(key)))
  await tx.done
}
