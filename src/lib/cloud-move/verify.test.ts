import { expect, test } from 'bun:test'
import { projectSnapshotSchemaV2 } from '@daw-browser/control'
import { compareCloudMoveSnapshots } from './verify'

const snapshot = (locators: Array<{ id: string; timeSec: number; name?: string }>) => projectSnapshotSchemaV2.parse({
  version: 'v2',
  project: {
    id: 'project-1', name: 'Project', revision: 3, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 1,
  },
  tracks: [], clips: [], processors: [], automation: [], sidechains: [], assets: [], assetFolders: [], locators,
})

const ids = { tracks: new Map<string, string>(), clips: new Map<string, string>(), assets: new Map<string, string>() }
const intro = { id: 'loc-1', timeSec: 4, name: 'Intro' }

test('a cloud copy with the same locators verifies', () => {
  expect(compareCloudMoveSnapshots({ local: snapshot([intro]), cloud: snapshot([intro]), ids })).toEqual([])
})

test('a cloud copy missing a locator, or holding a different one, fails verification', () => {
  expect(compareCloudMoveSnapshots({ local: snapshot([intro]), cloud: snapshot([]), ids }).map((difference) => difference.section)).toEqual(['locators'])
  expect(compareCloudMoveSnapshots({ local: snapshot([intro]), cloud: snapshot([{ ...intro, timeSec: 5 }]), ids }).map((difference) => difference.section)).toEqual(['locators'])
})
