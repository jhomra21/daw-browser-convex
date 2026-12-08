import { expect, test } from 'bun:test'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { createFreezeRenderHarness } from '~/test-support/freeze-render-harness'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { createFreezeController } from './freeze-controller'
import type { CloudFreezePort } from './freeze-project'
import { makeMidiClip, makeTrack } from './freeze-test-fixtures'

// The Convex client throws a raw message string and puts the typed control error on `data`.
const alreadyFrozen = Object.assign(
  new Error('[CONVEX M(trackFreezes:begin)] [Request ID: 1a2b3c] Server Error Uncaught ConvexError: {"message":"This track is already frozen."}'),
  { data: { version: 'v1', code: 'validation', message: 'This track is already frozen.' } },
)

test('a freeze the server refuses to start shows the server message, not the raw Convex error', async () => {
  const track: RuntimeTrack = makeTrack('t1', [makeMidiClip('c1', 0, 2)])

  const port: CloudFreezePort = {
    begin: async () => { throw alreadyFrozen },
    commit: async () => {}, cancel: async () => {}, unfreeze: async () => {},
    bounce: async () => { throw new Error('unused') }, flatten: async () => { throw new Error('unused') }, unflatten: async () => {},
    upload: async () => { throw new Error('unused') },
  }

  const harness = createFreezeRenderHarness({ projectId: 'project-1', userId: 'user-1', getTracks: () => [track], getCloudRenderRows: () => undefined, readAssetFile: async () => undefined })

  const controller = createFreezeController({
    projectId: 'project-1',
    project: { kind: 'cloud', port },
    runtime: 'browser',
    exportService: harness.service,
    readTrack: async () => track,
    getSidechainRoutes: () => [],
    getBpm: () => 120,
    listExternalProcessorTargetIds: async () => new Set<string>(),
    spool: createOpfsFreezeSpool(),
    pushHistory: () => {},
  })

  expect(await controller.freeze('t1')).toEqual({ type: 'error', reason: 'freeze-failed', message: 'This track is already frozen.' })
})
