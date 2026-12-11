import { expect, test } from 'bun:test'
import { externalPluginEntityKind } from '@daw-browser/external-plugins'

import { createLocalProjectEntityRow } from '~/lib/local-project-db'
import { planOrphanTrackRowCleanup } from './local-project-orphan-rows'

const effect = (id: string, targetId: string) => createLocalProjectEntityRow('effect', id, { id, targetId, effect: 'compressor', params: {} }, 1)
const external = (id: string, targetId: string) => createLocalProjectEntityRow(externalPluginEntityKind, id, { targetId }, 1)
const live = new Set(['audio', 'return', 'group'])

test('removes effect, instrument and external plugin rows of tracks that are gone', () => {
  const rows = [
    effect('gone:compressor', 'gone'),
    effect('track:gone:instrument', 'gone'),
    external('external-plugin:gone', 'gone'),
  ]

  expect(planOrphanTrackRowCleanup(rows, live)).toEqual([
    ['effect', 'gone:compressor'],
    ['effect', 'track:gone:instrument'],
    [externalPluginEntityKind, 'external-plugin:gone'],
  ])
})

test('keeps rows of existing tracks, return tracks, groups and the master', () => {
  const rows = [
    effect('audio:compressor', 'audio'),
    effect('return:reverb', 'return'),
    effect('group:eq', 'group'),
    effect('master:limiter', 'master'),
    external('external-plugin:master', 'master'),
    external('external-plugin:audio', 'audio'),
  ]

  expect(planOrphanTrackRowCleanup(rows, live)).toEqual([])
})

test('leaves rows it cannot attribute to a track and kinds it does not own', () => {
  const rows = [
    createLocalProjectEntityRow('effect', 'no-target', { id: 'no-target' }, 1),
    createLocalProjectEntityRow('effect', 'opaque', 'text', 1),
    createLocalProjectEntityRow('automation-envelope', 'a', { target: { kind: 'track', trackId: 'gone' } }, 1),
    createLocalProjectEntityRow('clip', 'c', { trackId: 'gone' }, 1),
  ]

  expect(planOrphanTrackRowCleanup(rows, live)).toEqual([])
})

test('has nothing to remove once the orphans are gone, and in an empty project', () => {
  const rows = [effect('gone:compressor', 'gone'), effect('audio:compressor', 'audio')]
  const remaining = rows.filter((row) => !planOrphanTrackRowCleanup(rows, live).some(([kind, id]) => kind === row.kind && id === row.id))

  expect(planOrphanTrackRowCleanup(remaining, live)).toEqual([])
  expect(planOrphanTrackRowCleanup([], new Set())).toEqual([])
})
