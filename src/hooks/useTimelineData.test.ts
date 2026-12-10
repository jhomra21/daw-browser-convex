import { expect, test } from 'bun:test'

import {
  createProjectWithKind,
  deleteCurrentCloudProjectAccess,
  deleteCurrentLocalProjectAccess,
  leaveCloudProjectAccess,
} from './useTimelineData'
import { getNextUntitledProjectName } from '../lib/project-naming'

const createProject = async (input: {
  kind: 'local' | 'cloud'
  name: string
  currentProjectId: string
}) => {
  const calls: string[] = []

  const projectId = await createProjectWithKind({
    ...input,
    ownerUserId: 'owner-1',
    createLocal: async (name) => {
      calls.push(`local:${name}`)

      return 'project:local-created'
    },
    createCloud: async (id, name) => {
      calls.push(`cloud:${id}:${name}`)
    },
    flushCurrentProject: async (id) => { calls.push(`flush:${id}`) },
    loadLocalProjects: async () => { calls.push('reload-local') },
    navigate: async (id) => { calls.push(`navigate:${id}`) },
  })

  return { calls, projectId }
}

test('creates a named cloud project from a local project', async () => {
  const result = await createProject({
    kind: 'cloud',
    name: 'Cloud',
    currentProjectId: 'project:local-current',
  })

  expect(result.projectId).not.toStartWith('project:')
  expect(result.calls).toContain(`cloud:${result.projectId}:Cloud`)
  expect(result.calls).toContain('flush:project:local-current')
})

test('creates a named local project from a cloud project', async () => {
  const result = await createProject({
    kind: 'local',
    name: 'Local',
    currentProjectId: 'cloud-current',
  })

  expect(result.projectId).toBe('project:local-created')
  expect(result.calls).toContain('local:Local')
})

test('a failed project list refresh does not undo or hide a created local project', async () => {
  const calls: string[] = []

  const projectId = await createProjectWithKind({
    kind: 'local',
    currentProjectId: '',
    createLocal: async () => 'project:local-created',
    createCloud: async () => {},
    flushCurrentProject: async () => {},
    loadLocalProjects: async () => { throw new Error('catalog blocked') },
    navigate: async (id) => { calls.push(`navigate:${id}`) },
  })

  expect(projectId).toBe('project:local-created')
  expect(calls).toEqual(['navigate:project:local-created'])
})

test('chooses the next untitled name across project kinds', () => {
  const projects = [
    { name: 'Untitled' },
    { name: 'Untitled 3' },
    { name: 'Cloud work' },
  ]

  const name = getNextUntitledProjectName(projects)

  expect(name).toBe('Untitled 2')
})

test('settles recording before revoking cloud project membership', async () => {
  const events: string[] = []
  await leaveCloudProjectAccess({
    settleActiveRecording: async () => { events.push('settle') },
    flushMidiWrites: async () => { events.push('flush') },
    revokeAccess: async () => { events.push('revoke') },
    purgeCache: async () => { events.push('purge') },
    reloadProjects: async () => { events.push('reload') },
  })
  expect(events).toEqual(['settle', 'flush', 'revoke', 'purge', 'reload'])
})

test('persists final MIDI before deleting and navigating from the current cloud project', async () => {
  const events: string[] = []
  await deleteCurrentCloudProjectAccess({
    settleActiveRecording: async () => { events.push('final-midi-persist') },
    deleteCurrentProject: async () => {
      events.push('delete')

      return { status: 'deleted', destinationProjectId: 'next-project' }
    },
    navigate: async () => { events.push('navigate') },
  })
  expect(events).toEqual(['final-midi-persist', 'delete', 'navigate'])
})

test('cancels current cloud project deletion when MIDI settlement fails', async () => {
  const events: string[] = []
  await expect(deleteCurrentCloudProjectAccess({
    settleActiveRecording: async () => {
      events.push('settle')
      throw new Error('MIDI recording could not be saved.')
    },
    deleteCurrentProject: async () => {
      events.push('delete')

      return { status: 'deleted', destinationProjectId: 'next-project' }
    },
    navigate: async () => { events.push('navigate') },
  })).rejects.toThrow('MIDI recording could not be saved.')
  expect(events).toEqual(['settle'])
})

test('navigates to a prepared local replacement before deleting the current local project', async () => {
  const events: string[] = []
  await deleteCurrentLocalProjectAccess({
    flushPendingWrites: async () => { events.push('flush') },
    createDestination: async () => {
      events.push('create')

      return 'next-project'
    },
    reloadProjects: async () => { events.push('reload') },
    navigate: async (projectId) => { events.push(`navigate:${projectId}`) },
    deleteCurrentProject: async () => { events.push('delete') },
  })
  expect(events).toEqual([
    'flush',
    'create',
    'reload',
    'navigate:next-project',
    'flush',
    'delete',
    'reload',
  ])
})

test('keeps the current local project when replacement navigation fails', async () => {
  const events: string[] = []
  await expect(deleteCurrentLocalProjectAccess({
    flushPendingWrites: async () => { events.push('flush') },
    createDestination: async () => {
      events.push('create')

      return 'next-project'
    },
    reloadProjects: async () => { events.push('reload') },
    navigate: async () => {
      events.push('navigate')
      throw new Error('Project transition failed.')
    },
    deleteCurrentProject: async () => { events.push('delete') },
  })).rejects.toThrow('Project transition failed.')
  expect(events).toEqual(['flush', 'create', 'reload', 'navigate'])
})
