import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createSignal } from 'solid-js'

import { createLocalExternalProcessorCache } from '~/lib/external-plugins'
import { createPlaybackSnapshotCompiler } from './create-playback-snapshot-compiler'

test('compiles the playback snapshot with the project time signature', async () => {
  const [volume] = createSignal(1)

  const compile = createPlaybackSnapshotCompiler({
    projectId: () => 'cloud-project', userId: () => '', fullView: { data: undefined }, renderTracks: () => [], bpm: () => 120,
    timeSignature: () => ({ numerator: 7, denominator: 8 }),
    sidechainRoutes: () => [], masterVolume: { volume }, effectsExportSnapshot: () => undefined, processorEdits: { sequence: () => 0 },
    localExternalProcessors: createLocalExternalProcessorCache(), browserSession: true, playbackRevision: () => 1, heldValues: () => new Map(),
  })

  const result = await compile({ state: 'stopped', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 }, undefined, () => [])

  if (!result.supported) throw new Error(result.reasons.join('; '))
  expect(result.snapshot.timeSignature).toEqual({ numerator: 7, denominator: 8 })
})
