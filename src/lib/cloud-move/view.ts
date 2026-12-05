import type { LocalProjectSyncStateRow } from '~/lib/local-project-db'
import type { CloudMoveBlocker } from './plan'

export type CloudMoveSummary = {
  blockers: CloudMoveBlocker[]
  uploadBytes: number
  assetCount: number
}

/** What the move hook needs from the local database and the executor; the app wires the real ones, a fixture injects its own. */
export type CloudMovePorts = {
  readJournal: (projectId: string) => Promise<readonly LocalProjectSyncStateRow[]>
  summarize: (projectId: string) => Promise<CloudMoveSummary>
  run: (projectId: string, onPhase: (phase: number) => void) => Promise<{ cloudProjectId: string }>
  cancel: (projectId: string) => Promise<void>
}

/** A failed run as the UI shows it: `sections` names what differs after a verify failure. */
export class CloudMoveRunError extends Error {
  constructor(message: string, readonly sections: string[]) {
    super(message)
    this.name = 'CloudMoveRunError'
  }
}

type Availability = { enabled: boolean; reason?: string }

export type CloudMoveStatus = 'idle' | 'running' | 'interrupted' | 'moved'

/** The move as the dashboard, the dialog and the banner read it. */
export type CloudMoveMenuModel = {
  status: CloudMoveStatus
  cloudProjectId?: string
  dialogOpen: boolean
  summary?: CloudMoveSummary
  phase: number
  failure?: { message: string; sections: string[] }
  /** The Move to cloud button: signed in. */
  canMove: Availability
  /** The dialog's confirm: signed in and no blocker. */
  canStart: Availability
  onMoveToCloud: () => void | Promise<void>
  /** Starts the move, resumes an interrupted one, or retries after an error: the executor continues from the journal. */
  onStart: () => void
  onCancel: () => void
  onClose: () => void
  onOpenCloudProject: () => void
}

const PHASE_LABELS = [
  'Creating the cloud project',
  'Copying project settings',
  'Uploading audio files',
  'Creating tracks',
  'Creating clips',
  'Copying devices and effects',
  'Copying mixer and routing',
  'Copying automation',
  'Copying MIDI mappings and locators',
  'Copying frozen tracks',
  'Checking the cloud copy',
] as const

export const CLOUD_MOVE_PHASE_COUNT = PHASE_LABELS.length

export const cloudMovePhaseLabel = (phase: number) => PHASE_LABELS[phase] ?? PHASE_LABELS[PHASE_LABELS.length - 1]

export const formatUploadSize = (bytes: number) => {
  if (bytes === 0) return '0 MB'

  return bytes < 100_000 ? 'less than 0.1 MB' : `${(bytes / 1_000_000).toFixed(1)} MB`
}

export const describeCloudMoveBlocker = (blocker: CloudMoveBlocker) => (
  blocker.reason === 'vst3'
    ? `${blocker.trackName} has a VST3 plug-in. Bounce Track in Place or freeze and flatten it first.`
    : `${blocker.clipName} on ${blocker.trackName} has no audio file.`
)

export const cloudMoveAvailability = (input: { signedIn: boolean; blockers: readonly CloudMoveBlocker[] }): Availability => {
  if (!input.signedIn) return { enabled: false, reason: 'Sign in to move this project to the cloud' }

  return input.blockers.length > 0 ? { enabled: false } : { enabled: true }
}
