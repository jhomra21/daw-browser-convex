import type { ControlActionV1, ControlPreviewRequestV1, ProjectSnapshotV2 } from '@daw-browser/control'
import { isProjectControlRevisionConflict, type ProjectControlClient } from '~/lib/project-control-client'

// One keyed edit through the project control path: fresh snapshot, preview, commit. An edit with no action, or one the
// preview says changes nothing, commits nothing. A revision conflict rebuilds the action from a fresh snapshot once; the
// stale request is never retried unchanged. Resolves with the project as it stands after the edit.
export const commitProjectAction = async (
  control: ProjectControlClient,
  projectId: string,
  build: (snapshot: ProjectSnapshotV2) => ControlActionV1 | undefined,
): Promise<ProjectSnapshotV2> => {
  for (let attempt = 0; ; attempt++) {
    const before = await control.snapshotV2()
    const action = build(before)

    if (!action) return before
    const request: ControlPreviewRequestV1 = { version: 'v1', projectId, expectedRevision: before.project.revision, actions: [action] }

    try {
      if (!(await control.previewV1(request)).applied) return before
      await control.commitV1({ ...request, idempotencyKey: crypto.randomUUID() })

      return await control.snapshotV2()
    } catch (error) {
      if (attempt > 0 || !isProjectControlRevisionConflict(error)) throw error
    }
  }
}
