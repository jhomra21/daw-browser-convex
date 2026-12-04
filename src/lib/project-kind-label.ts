import type { LocalProjectMode } from '~/lib/local-project-db'

type ProjectKindInput = {
  local: boolean
  /** A `project:` cloud row with no local entry on this device. */
  cloudBackupOnly?: boolean
  mode?: LocalProjectMode
  /** `moving` covers a move that is running or interrupted. */
  move?: 'moving' | 'moved'
}

export const projectKindLabel = ({ local, cloudBackupOnly, mode, move }: ProjectKindInput) => {
  if (cloudBackupOnly) return { label: 'Cloud backup', help: 'A private backup of a local project from another device. Open it and restore it to work on it here.' }

  if (!local) return { label: 'Cloud project', help: 'Shared and synced. Collaborators see changes live.' }

  if (move === 'moved') return { label: 'Local · moved to cloud', help: 'This copy is no longer backed up. Open the cloud project to keep working.' }

  if (move === 'moving') return { label: 'Moving to cloud...', help: 'Copying this project to the cloud. Editing is paused until it finishes.' }

  if (mode === 'backup') return { label: 'Local · cloud backup', help: 'A private copy is kept in your cloud. It cannot be shared or edited by others.' }

  return { label: 'Local project', help: 'Stored on this device. Not shared.' }
}
