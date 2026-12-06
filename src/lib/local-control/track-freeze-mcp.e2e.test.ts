import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import {
  controlApprovalResultSchemaV1, controlCapabilitiesSchemaV1, controlCapabilitiesSchemaV2, controlCommitResultSchemaV1, controlHistoryResultSchemaV1,
  controlPreviewResultSchemaV1, controlRecoveriesResultSchemaV1, projectSnapshotSchemaV1, projectSnapshotSchemaV2, type ControlActionV1,
} from '@daw-browser/control'
import type { ControlService } from '../../../packages/control-mcp/src/index'
import { createMcpTranscript } from '../../../packages/control-mcp/src/mcp-transcript'
import { serializeJsonValue } from '~/lib/json'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { freezeAssetRow } from '~/lib/freeze/local-freeze-test-support'
import { listLocalTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { localControlTrackFreezeFingerprints } from './local-control-track-freezes'
import { createLocalControlService } from './local-control-service'

// Discover, snapshot, preview, commit and re-observe track.freeze.set and track.freeze.clear through the MCP server on a local project.
const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }
const renderedWith = { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } }

test('an MCP client freezes and unfreezes a local track', async () => {
  const project = await createLocalProject(`Freeze transcript ${crypto.randomUUID()}`)
  const local = createLocalControlService({ actor })

  const service: ControlService = {
    capabilities: async () => controlCapabilitiesSchemaV1.parse(local.capabilities()),
    capabilitiesV2: async () => controlCapabilitiesSchemaV2.parse(local.capabilitiesV2()),
    snapshot: async (input) => projectSnapshotSchemaV1.parse(await local.snapshot(serializeJsonValue(input))),
    snapshotV2: async (input) => projectSnapshotSchemaV2.parse(await local.snapshotV2(serializeJsonValue(input))),
    preview: async (request) => controlPreviewResultSchemaV1.parse(await local.preview(serializeJsonValue(request))),
    commit: async (request) => controlCommitResultSchemaV1.parse(await local.commit(serializeJsonValue(request))),
    requestApproval: async (request) => controlApprovalResultSchemaV1.parse(await local.requestApproval(serializeJsonValue(request))),
    history: async (query) => controlHistoryResultSchemaV1.parse(await local.history(serializeJsonValue(query))),
    recoveries: async (query) => controlRecoveriesResultSchemaV1.parse(await local.recoveries(serializeJsonValue(query))),
  }

  const mcp = createMcpTranscript(service)
  const ref = (id: string) => ({ source: 'persisted' as const, id })

  const seeded = await local.commit({
    version: 'v1', projectId: project.id, idempotencyKey: 'seed-track',
    actions: [{ kind: 'track.create', clientRef: 'keys', trackKind: 'instrument' }],
  })

  const trackId = seeded.resolvedRefs.find((entry) => entry.clientRef === 'keys')?.id ?? ''

  const seededClip = await local.commit({
    version: 'v1', projectId: project.id, idempotencyKey: 'seed-clip',
    actions: [{ kind: 'clip.midi.create', clientRef: 'clip', track: ref(trackId), startSec: 2, duration: 4, wave: 'sine', notes: [] }],
  })

  const clipId = seededClip.resolvedRefs.find((entry) => entry.clientRef === 'clip')?.id ?? ''
  const db = await openLocalProjectDb(project.id)
  await db.put('assets', freezeAssetRow('freeze-asset-1'))

  const capabilities = await mcp.call('control_capabilities_v2', {})
  expect(capabilities.output).toMatchObject({ executionTarget: 'local-project' })
  expect(JSON.stringify(capabilities.output)).toContain('track.freeze.set')
  expect(JSON.stringify(capabilities.output)).toContain('track.freeze.clear')

  const observed = async () => projectSnapshotSchemaV2.parse((await mcp.call('control_snapshot_v2', { projectId: project.id })).output)
  const before = await observed()
  expect(before.trackFreezes).toEqual([])

  const fingerprints = localControlTrackFreezeFingerprints({ entities: await db.getAll('entities'), assets: await db.getAll('assets') }, trackId, renderedWith, 120)

  if (!fingerprints) throw new Error('Expected the track to exist.')

  const set: ControlActionV1 = {
    kind: 'track.freeze.set', track: ref(trackId), freezeId: 'freeze-1',
    segments: [{ id: 'seg-1', asset: ref('freeze-asset-1'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { [clipId]: 'w1' }, renderedBpm: 120, renderedWith, fingerprints,
  }

  const setPreview = await mcp.call('control_preview', { version: 'v1', projectId: project.id, expectedRevision: before.project.revision, actions: [set] })
  expect(setPreview.failed).toBe(false)
  expect(setPreview.output).toMatchObject({ applied: true, approval: { required: false } })
  expect((await mcp.call('control_commit', { version: 'v1', projectId: project.id, expectedRevision: before.project.revision, idempotencyKey: 'freeze-set', actions: [set] })).failed).toBe(false)
  const frozen = await observed()
  expect(frozen.trackFreezes).toHaveLength(1)
  expect(frozen.trackFreezes[0]).toMatchObject({ id: 'freeze-1', trackId, segments: [{ assetId: 'freeze-asset-1' }] })
  expect(await listLocalTrackFreezes(project.id)).toHaveLength(1)

  const clear: ControlActionV1 = { kind: 'track.freeze.clear', track: ref(trackId) }
  const clearPreview = await mcp.call('control_preview', { version: 'v1', projectId: project.id, expectedRevision: frozen.project.revision, actions: [clear] })
  expect(clearPreview.failed).toBe(false)
  expect((await mcp.call('control_commit', { version: 'v1', projectId: project.id, expectedRevision: frozen.project.revision, idempotencyKey: 'freeze-clear', actions: [clear] })).failed).toBe(false)
  expect((await observed()).trackFreezes).toEqual([])
  expect(await listLocalTrackFreezes(project.id)).toEqual([])

  await Bun.write(new URL('../../../acceptance-reports/track-freeze-control/mcp-local.json', import.meta.url), `${JSON.stringify({ suite: 'src/lib/local-control/track-freeze-mcp.e2e.test.ts', target: 'local project', steps: mcp.steps }, null, 2)}\n`)
})
