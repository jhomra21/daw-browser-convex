import { expect, test } from 'bun:test'
import { mergeProjectLists } from './merge-project-lists'

test('a local project listed in the cloud as a backup shell appears once, from the local list', () => {
  const merged = mergeProjectLists(
    [{ projectId: 'project:abc', name: 'project:abc' }, { projectId: 'cloud-1', name: 'Shared' }],
    [{ projectId: 'project:abc', name: 'Song', mode: 'backup' }],
  )

  expect(merged).toEqual([
    { projectId: 'cloud-1', name: 'Shared' },
    { projectId: 'project:abc', name: 'Song', mode: 'backup' },
  ])
})

test('a backup shell with no local project on this device is not listed', () => {
  expect(mergeProjectLists([{ projectId: 'project:other-device', name: 'Untitled' }], [])).toEqual([])
})
