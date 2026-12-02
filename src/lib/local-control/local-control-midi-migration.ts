import { planLegacyMidiMappingMigration } from '@daw-browser/control-core'
import { semanticSnapshotDigest } from './local-control-digest'
import { materializeLocalControlSnapshot } from './local-control-model'
import { localMidiMappingsRow } from './local-control-midi-mappings'
import { withLocalControlTransaction } from './local-control-state'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { CLIP_ROW_KIND } from '~/lib/local-project-rows'

// Marks a project whose clip MIDI mappings already moved to the project list, so the migration runs once.
const LOCAL_MIDI_MAPPINGS_MIGRATED_KEY = 'midi-mappings-migrated'

/**
 * Moves the clip mappings of a local project into its project mappings in one control transaction:
 * a failed plan aborts it, so the clips keep their mappings and the marker stays unwritten for the retry.
 */
const migrateInTransaction = (projectId: string) => withLocalControlTransaction(projectId, 'readwrite', (context) => {
  if (context.rows.projectState.some((row) => row.key === LOCAL_MIDI_MAPPINGS_MIGRATED_KEY)) return { status: 'already-migrated' as const }

  const now = Date.now()
  const plan = planLegacyMidiMappingMigration(context.snapshot)

  if (plan.migratedClipIds.length > 0) {
    const migrated = new Set(plan.migratedClipIds)

    const snapshot = {
      ...context.snapshot,
      project: { ...context.snapshot.project, revision: context.snapshot.project.revision + 1 },
      clips: context.snapshot.clips.map((clip) => clip.midi && migrated.has(clip.id) ? { ...clip, midi: { ...clip.midi, mappings: [] } } : clip),
      midiMappings: plan.midiMappings,
    }

    const model = materializeLocalControlSnapshot({
      entities: context.rows.entities,
      assets: context.rows.assets,
      projectState: context.rows.projectState,
    }, snapshot, now)

    for (const row of model.entities) {
      if (row.kind === CLIP_ROW_KIND && migrated.has(row.id)) context.write.entity(row)
    }

    context.write.projectState(localMidiMappingsRow(plan.midiMappings, now))
    context.write.controlState({ version: 2, revision: snapshot.project.revision, digest: semanticSnapshotDigest(snapshot), updatedAt: now })
  }

  context.write.projectState({ key: LOCAL_MIDI_MAPPINGS_MIGRATED_KEY, value: { version: 1 }, updatedAt: now })

  return { status: 'migrated' as const }
})

export const migrateLocalLegacyMidiMappings = async (projectId: string) => {
  const result = await migrateInTransaction(projectId)

  // Mapping subscriptions that read before the commit re-read on this, as they do for any other local control commit.
  if (result.status === 'migrated') notifyLocalProjectChanged(projectId)

  return result
}
