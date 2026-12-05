import { canonicalJson, type ProjectSnapshotV2 } from '@daw-browser/control'
import { rebaseInstrumentAutomationParameter } from '@daw-browser/shared'

/** Where each local id went. Processor instance ids are not here: the move keeps them. */
export type CloudMoveIds = {
  tracks: ReadonlyMap<string, string>
  clips: ReadonlyMap<string, string>
  assets: ReadonlyMap<string, string>
}

export type CloudMoveDifference = { section: string; local: string; cloud: string }

const same = (ids: ReadonlyMap<string, string>, id: string) => ids.get(id) ?? id

const optionalSame = (ids: ReadonlyMap<string, string>, id: string | undefined) => (id === undefined ? undefined : same(ids, id))

const byKey = <Value>(key: (value: Value) => string) => (left: Value, right: Value) => key(left).localeCompare(key(right))

type Target = { trackId: string } | { master: true }

const targetKey = (target: Target) => ('trackId' in target ? target.trackId : 'master')

/**
 * The local snapshot as the cloud project should read it: ids rewritten through the move's maps, and the fields the cloud
 * chooses for itself (revisions, timestamps, row ids, freeze fingerprints) left out.
 */
const expected = (local: ProjectSnapshotV2, ids: CloudMoveIds) => {
  const target = (value: Target): Target => ('trackId' in value ? { trackId: same(ids.tracks, value.trackId) } : value)

  const parameterOf = (value: Target, parameterId: string) => (
    'trackId' in value ? rebaseInstrumentAutomationParameter(same(ids.tracks, value.trackId), parameterId) : parameterId
  )

  return {
    project: {
      tempoBpm: local.project.tempoBpm,
      timeSignature: local.project.timeSignature,
      loop: local.project.loop,
      masterVolume: local.project.masterVolume,
    },
    tracks: [...local.tracks].sort((left, right) => left.index - right.index).map(({ index: _index, ...track }) => ({
      ...track,
      id: same(ids.tracks, track.id),
      groupId: optionalSame(ids.tracks, track.groupId),
      outputTargetId: optionalSame(ids.tracks, track.outputTargetId),
      sends: track.sends.map((send) => ({ ...send, targetTrackId: same(ids.tracks, send.targetTrackId) })),
    })),
    clips: local.clips.map((clip) => ({
      ...clip,
      id: same(ids.clips, clip.id),
      trackId: same(ids.tracks, clip.trackId),
      source: clip.source && { ...clip.source, assetId: same(ids.assets, clip.source.assetId) },
    })).sort(byKey((clip) => clip.id)),
    processors: [...local.processors].sort((left, right) => left.index - right.index).map(({ id: _id, index: _index, target: owner, ...processor }) => ({
      ...processor,
      target: target(owner),
    })),
    automation: local.automation.map((envelope) => ({
      ...envelope,
      target: target(envelope.target),
      parameterId: parameterOf(envelope.target, envelope.parameterId),
    })),
    sidechains: local.sidechains.map((route) => ({
      ...route,
      sourceTrackId: same(ids.tracks, route.sourceTrackId),
      targetTrackId: same(ids.tracks, route.targetTrackId),
    })),
    locators: local.locators,
    midiMappings: local.midiMappings.map((mapping) => ({
      ...mapping,
      target: { ...mapping.target, ...target(mapping.target), parameterId: parameterOf(mapping.target, mapping.target.parameterId) },
    })),
    trackFreezes: local.trackFreezes.map(({ fingerprints: _fingerprints, ...freeze }) => ({
      ...freeze,
      trackId: same(ids.tracks, freeze.trackId),
      segments: freeze.segments.map((segment) => ({ ...segment, assetId: same(ids.assets, segment.assetId) })),
      clipWindowIds: Object.fromEntries(Object.entries(freeze.clipWindowIds).map(([clipId, windowId]) => [same(ids.clips, clipId), windowId])),
    })),
    assets: local.assets.map(({ createdAt: _createdAt, updatedAt: _updatedAt, ...asset }) => ({ ...asset, id: same(ids.assets, asset.id) })).sort(byKey((asset) => asset.id)),
  }
}

const actual = (cloud: ProjectSnapshotV2) => ({
  project: {
    tempoBpm: cloud.project.tempoBpm,
    timeSignature: cloud.project.timeSignature,
    loop: cloud.project.loop,
    masterVolume: cloud.project.masterVolume,
  },
  tracks: [...cloud.tracks].sort((left, right) => left.index - right.index).map(({ index: _index, ...track }) => track),
  clips: [...cloud.clips].sort(byKey((clip) => clip.id)),
  processors: [...cloud.processors].sort((left, right) => left.index - right.index).map(({ id: _id, index: _index, ...processor }) => processor),
  automation: cloud.automation,
  sidechains: cloud.sidechains,
  locators: cloud.locators,
  midiMappings: cloud.midiMappings,
  trackFreezes: cloud.trackFreezes.map(({ fingerprints: _fingerprints, ...freeze }) => freeze),
  assets: cloud.assets.map(({ createdAt: _createdAt, updatedAt: _updatedAt, ...asset }) => asset).sort(byKey((asset) => asset.id)),
})

// Lists whose order the project does not define are compared as sets of rows; processors keep their chain order per target.
type Comparable = {
  processors: ReadonlyArray<{ target: Target; processor: { kind: string } }>
  automation: readonly object[]
  sidechains: readonly object[]
  midiMappings: ReadonlyArray<{ id: string }>
  trackFreezes: ReadonlyArray<{ id: string }>
}

const normalized = <Snapshot extends Comparable>(snapshot: Snapshot) => {
  const stable = {
    ...snapshot,
    processors: snapshot.processors.map((processor) => ({ ...processor, owner: targetKey(processor.target) })),
    automation: [...snapshot.automation].sort(byKey((envelope) => canonicalJson(envelope))),
    sidechains: [...snapshot.sidechains].sort(byKey((route) => canonicalJson(route))),
    midiMappings: [...snapshot.midiMappings].sort(byKey((mapping) => mapping.id)),
    trackFreezes: [...snapshot.trackFreezes].sort(byKey((freeze) => freeze.id)),
  }

  return { ...stable, processors: ownerGrouped(stable.processors) }
}

// The instrument and arpeggiator sit beside the audio effect chain, not in it, so only the audio effects keep their order.
const isInstrumentSlot = (row: { processor: { kind: string } }) => row.processor.kind === 'instrument' || row.processor.kind === 'arpeggiator'

const ownerGrouped = <Row extends { owner: string; processor: { kind: string } }>(rows: readonly Row[]) => Object.fromEntries(
  [...new Set(rows.map((row) => row.owner))].sort().map((owner) => {
    const owned = rows.filter((row) => row.owner === owner)

    return [owner, [...owned.filter(isInstrumentSlot).sort(byKey((row) => row.processor.kind)), ...owned.filter((row) => !isInstrumentSlot(row))]]
  }),
)

/**
 * Compares the local project with the cloud project the move built, section by section, through the id maps. Empty when
 * the cloud project reads the same as the local one; any entry fails the move.
 */
export const compareCloudMoveSnapshots = (input: { local: ProjectSnapshotV2; cloud: ProjectSnapshotV2; ids: CloudMoveIds }): CloudMoveDifference[] => {
  const local = normalized(expected(input.local, input.ids))
  const cloud = normalized(actual(input.cloud))

  const cloudSections = new Map(Object.entries(cloud))

  return Object.entries(local).flatMap(([section, value]): CloudMoveDifference[] => {
    const left = canonicalJson(value)
    const right = canonicalJson(cloudSections.get(section))

    return left === right ? [] : [{ section, local: left, cloud: right }]
  })
}
