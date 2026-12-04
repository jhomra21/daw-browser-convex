import { expect, test } from 'bun:test'
import { projectKindLabel } from './project-kind-label'

test('a local project that is not backed up', () => {
  expect(projectKindLabel({ local: true, mode: 'local-only' })).toEqual({
    label: 'Local project',
    help: 'Stored on this device. Not shared.',
  })
  expect(projectKindLabel({ local: true })).toEqual(projectKindLabel({ local: true, mode: 'local-only' }))
})

test('a local project with cloud backup on', () => {
  expect(projectKindLabel({ local: true, mode: 'backup' })).toEqual({
    label: 'Local · cloud backup',
    help: 'A private copy is kept in your cloud. It cannot be shared or edited by others.',
  })
})

test('a cloud project', () => {
  expect(projectKindLabel({ local: false })).toEqual({
    label: 'Cloud project',
    help: 'Shared and synced. Collaborators see changes live.',
  })
})

test('a local project that was moved to the cloud, whatever its stored mode', () => {
  const moved = {
    label: 'Local · moved to cloud',
    help: 'This copy is no longer backed up. Open the cloud project to keep working.',
  }

  expect(projectKindLabel({ local: true, mode: 'local-only', move: 'moved' })).toEqual(moved)
  expect(projectKindLabel({ local: true, mode: 'backup', move: 'moved' })).toEqual(moved)
})

test('a local project that is moving or whose move was interrupted', () => {
  expect(projectKindLabel({ local: true, mode: 'backup', move: 'moving' }).label).toBe('Moving to cloud...')
})

test('a cloud backup of a local project from another device', () => {
  expect(projectKindLabel({ local: false, cloudBackupOnly: true })).toEqual({
    label: 'Cloud backup',
    help: 'A private backup of a local project from another device. Open it and restore it to work on it here.',
  })
})

test('the raw mode strings never reach the screen', () => {
  const shown = [
    projectKindLabel({ local: true, mode: 'local-only' }),
    projectKindLabel({ local: true, mode: 'backup' }),
    projectKindLabel({ local: false }),
  ].map((entry) => entry.label)

  expect(shown.some((label) => label === 'local-only' || label === 'backup')).toBe(false)
})
