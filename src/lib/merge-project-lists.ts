import { isLocalId } from '@daw-browser/shared'

/**
 * The project list: the signed-in user's cloud projects and the local ones on this device. A backed-up local project also owns a
 * cloud row under its own `project:` id; that row is a backup shell, so the local entry is the only listing of it.
 */
export const mergeProjectLists = <Project extends { projectId: string }>(cloud: readonly Project[], local: readonly Project[]): Project[] => {
  const byId = new Map<string, Project>()

  for (const project of cloud) {
    if (!isLocalId('project', project.projectId)) byId.set(project.projectId, project)
  }

  for (const project of local) byId.set(project.projectId, project)

  return [...byId.values()]
}
