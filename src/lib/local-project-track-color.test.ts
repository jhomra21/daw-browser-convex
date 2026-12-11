import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { TRACK_COLOR_PALETTE } from '@daw-browser/shared'

import { createLocalProject } from './local-project-db'
import { createLocalTimelineRepository } from './timeline-repository/local-timeline-repository'

test('a new local project starts with its first track in the first palette color', async () => {
  const project = await createLocalProject(`First track color ${crypto.randomUUID()}`)
  const { tracks } = await createLocalTimelineRepository(project.id).loadSnapshot()

  expect(tracks.map((track) => track.color)).toEqual([TRACK_COLOR_PALETTE[0]])
})
