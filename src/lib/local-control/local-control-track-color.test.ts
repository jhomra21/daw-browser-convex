import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { TRACK_COLOR_PALETTE } from '@daw-browser/shared'

import { createLocalProject } from '~/lib/local-project-db'
import { createLocalControlService } from './local-control-service'

const colors = async (service: ReturnType<typeof createLocalControlService>, projectId: string) =>
  (await service.snapshotV2({ projectId })).tracks.map((track) => track.color)

test('local control gives each created track the next palette color and keeps an explicit one', async () => {
  const project = await createLocalProject(`Track colors ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor: { subject: 'color-test', tokenIdentifier: 'color-test' } })

  // The new project's first track already took palette[0].
  expect(await colors(service, project.id)).toEqual([TRACK_COLOR_PALETTE[0]])

  const preview = await service.preview({
    version: 'v1',
    projectId: project.id,
    actions: [{ kind: 'track.create', clientRef: 'a', trackKind: 'audio' }],
  })

  expect(preview.applied).toBe(true)

  await service.commit({
    version: 'v1',
    projectId: project.id,
    idempotencyKey: 'create-colored-tracks',
    actions: [
      { kind: 'track.create', clientRef: 'a', trackKind: 'audio' },
      { kind: 'track.create', clientRef: 'b', trackKind: 'instrument' },
      { kind: 'track.create', clientRef: 'custom', trackKind: 'audio', color: '#123456' },
      { kind: 'track.create', clientRef: 'ret', trackKind: 'audio', channelRole: 'return' },
    ],
  })

  expect(await colors(service, project.id)).toEqual([
    TRACK_COLOR_PALETTE[0],
    TRACK_COLOR_PALETTE[1],
    TRACK_COLOR_PALETTE[2],
    '#123456',
    TRACK_COLOR_PALETTE[3],
  ])
})
