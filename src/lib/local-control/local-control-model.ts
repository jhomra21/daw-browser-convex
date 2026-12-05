import {
  automationTargetKey,
  automationValuesVersionStamp,
  createAutomationTarget,
  createAudioEffectInstanceId,
  createInstrumentInstanceId,
  isAudioEffectKind,
  isJsonNumber,
  isJsonObject,
  isJsonString,
  normalizeLegacyMidiClip,
  type AutomationTarget,
  type AudioSourceKind,
  type JsonObject,
  type JsonValue,
} from '@daw-browser/shared'
import type { ProjectSnapshotV2 } from '@daw-browser/control'
import {
  createLocalProjectEntityRow,
  LOCAL_CONTROL_PROJECT_METADATA_KEY,
  type LocalProjectAssetRow,
  type LocalProjectEntityRow,
  type LocalProjectStateRow,
  type LocalProjectStoredValue,
} from '~/lib/local-project-db'
import {
  externalPluginEntityKind,
  parseExternalProcessorValue,
  type ExternalProcessor,
} from '@daw-browser/external-plugins'
import {
  localAssetFolderKey,
  parseLocalAssetFolderRow,
} from '~/lib/local-asset-folders'
import {
  localEffectParamsVersionStamp,
  localEffectRowId,
  localSidechainRouteRowId,
  type LocalEffectKind,
  type LocalEffectRow,
} from '~/lib/local-effects'
import type { TimelineClipRow, TimelineTrackRow } from '~/lib/timeline-repository/types'
import { parseExternalPluginJsonValue } from '~/lib/external-plugin-json'
import { localMidiMappingsRow, LOCAL_MIDI_MAPPINGS_KEY } from './local-control-midi-mappings'
import { localTrackFreezeRecord } from './local-control-track-freeze-record'
import { readTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { AUTOMATION_ROW_KIND, CLIP_ROW_KIND, EFFECT_ROW_KIND, isLocalProjectStoredObject, LOCATOR_ROW_KIND, SIDECHAIN_ROW_KIND, TRACK_FREEZE_ROW_KIND, TRACK_ROW_KIND } from '~/lib/local-project-rows'

const isStoredString = (value: LocalProjectStoredValue): value is string => typeof value === 'string'
const isStoredBoolean = (value: LocalProjectStoredValue): value is boolean => typeof value === 'boolean'

const isStoredFiniteNumber = (value: LocalProjectStoredValue): value is number => (
  typeof value === 'number' && Number.isFinite(value)
)

export const parseLocalProjectStoredJsonValue = (
  value: LocalProjectStoredValue,
): JsonValue | undefined => {
  if (value === null) return null

  if (isStoredString(value) || isStoredBoolean(value) || isStoredFiniteNumber(value)) return value

  if (Array.isArray(value)) {
    const result: JsonValue[] = []

    for (const entry of value) {
      const parsed = parseLocalProjectStoredJsonValue(entry)

      if (parsed === undefined) return undefined
      result.push(parsed)
    }

    return result
  }

  if (!isLocalProjectStoredObject(value)) return undefined
  const result: Array<readonly [string, JsonValue]> = []

  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue
    const parsed = parseLocalProjectStoredJsonValue(entry)

    if (parsed === undefined) return undefined
    result.push([key, parsed])
  }

  return Object.fromEntries(result)
}

const stringField = (value: JsonObject | undefined, key: string) => (
  isJsonString(value?.[key]) ? value[key] : undefined
)

const numberField = (value: JsonObject | undefined, key: string) => (
  isJsonNumber(value?.[key]) ? value[key] : undefined
)

const timeField = (value: JsonObject | undefined, key: string, fallback: number) => (
  isJsonNumber(value?.[key]) ? value[key] : fallback
)

const isAudioSourceKind = (kind: string): kind is AudioSourceKind => (
  kind === 'upload' || kind === 'url' || kind === 'recording'
)

const audioSourceKindField = (value: JsonObject | undefined) => {
  const kind = stringField(value, 'sourceKind')

  return kind !== undefined && isAudioSourceKind(kind) ? kind : undefined
}

const localProcessorKind = (
  target: ProjectSnapshotV2['processors'][number]['target'],
  kind: string,
): LocalEffectKind | undefined => {
  if (kind === 'instrument') return 'instrument'

  if (kind === 'arpeggiator') return 'arp'

  if (!isAudioEffectKind(kind)) return undefined

  return 'master' in target ? `master-${kind}` : kind
}

const localMidi = (value: ProjectSnapshotV2['clips'][number]['midi']): TimelineClipRow['midi'] => {
  if (!value) return undefined

  return normalizeLegacyMidiClip(value)
}

type LocalControlModel = {
  entities: readonly LocalProjectEntityRow[]
  assets: readonly LocalProjectAssetRow[]
  projectState: readonly LocalProjectStateRow[]
}

type MaterializedLocalControlModel = LocalControlModel & {
  replaced: {
    entities: Array<{ kind: string; id: string }>
    assets: string[]
    projectState: string[]
  }
}

const rowsByKind = (rows: readonly LocalProjectEntityRow[], kind: string) => new Map(
  rows.flatMap((row) => {
    if (row.kind !== kind) return []
    const value = parseLocalProjectStoredJsonValue(row.value)

    return isJsonObject(value) ? [{ ...row, value }] : []
  }).map((row) => [row.id, row]),
)

export const materializeLocalControlSnapshot = (
  model: LocalControlModel,
  snapshot: ProjectSnapshotV2,
  timestamp: number,
  assetFallbacks: ReadonlyMap<string, LocalProjectAssetRow> = new Map(),
  removedAssetIds: ReadonlySet<string> = new Set(),
  removedEntities: ReadonlySet<string> = new Set(),
  migratedLegacySynthIds: ReadonlySet<string> = new Set(),
  sampleUrlFallbacks: ReadonlyMap<string, string> = new Map(),
  historyRefFallbacks: ReadonlyMap<string, string> = new Map(),
  externalProcessorFallbacks: ReadonlyMap<string, ExternalProcessor> = new Map(),
): MaterializedLocalControlModel => {
  const tracks = rowsByKind(model.entities, TRACK_ROW_KIND)
  const clips = rowsByKind(model.entities, CLIP_ROW_KIND)
  const effects = rowsByKind(model.entities, EFFECT_ROW_KIND)
  const externalProcessors = rowsByKind(model.entities, externalPluginEntityKind)
  const automation = rowsByKind(model.entities, AUTOMATION_ROW_KIND)
  const sidechains = rowsByKind(model.entities, SIDECHAIN_ROW_KIND)

  const canonicalIds = new Map<string, Set<string>>([
    [TRACK_ROW_KIND, new Set(snapshot.tracks.map((item) => item.id))],
    [CLIP_ROW_KIND, new Set(snapshot.clips.map((item) => item.id))],
    [EFFECT_ROW_KIND, new Set(snapshot.processors.flatMap((item) => {
      const kind = localProcessorKind(item.target, item.processor.kind)

      if (!kind) return []
      const targetId = 'master' in item.target ? 'master' : item.target.trackId

      const instanceId = item.instanceId ?? (
        item.processor.kind === 'instrument' ? createInstrumentInstanceId() : createAudioEffectInstanceId()
      )

      return [localEffectRowId(
        targetId,
        kind,
        item.processor.kind === 'instrument' || kind === 'arp' ? undefined : instanceId,
      )]
    }))],
    [externalPluginEntityKind, new Set(snapshot.processors.flatMap((item) => (
      item.processor.kind === 'external-vst3' ? [item.id] : []
    )))],
    [AUTOMATION_ROW_KIND, new Set(snapshot.automation.map((item) => automationTargetKey(
    'master' in item.target
      ? createAutomationTarget({ kind: 'master' }, item.effectInstanceId)
      : createAutomationTarget({ kind: 'track', trackId: item.target.trackId }, item.effectInstanceId),
      item.parameterId,
    )))],
    [SIDECHAIN_ROW_KIND, new Set(snapshot.sidechains.map((item) => (
      localSidechainRouteRowId(item.targetTrackId, item.effectInstanceId)
    )))],
    [TRACK_FREEZE_ROW_KIND, new Set(snapshot.trackFreezes.map((item) => item.trackId))],
    [LOCATOR_ROW_KIND, new Set(snapshot.locators.map((item) => item.id))],
  ])

  const replaceableEntities = model.entities.filter((row) => (
    canonicalIds.get(row.kind)?.has(row.id) === true
    || removedEntities.has(`${row.kind}:${row.id}`)
  ))

  const entities = model.entities.filter((row) => !replaceableEntities.includes(row))

  for (const item of snapshot.tracks) {
    const existingValue = tracks.get(item.id)?.value
    const existing = isJsonObject(existingValue) ? existingValue : undefined

    const row: TimelineTrackRow = {
      ...existing,
      id: item.id,
      historyRef: stringField(existing, 'historyRef') ?? item.id,
      name: item.name,
      index: item.index,
      volume: item.volume,
      pan: item.pan,
      muted: item.muted,
      soloed: item.soloed,
      kind: item.kind,
      channelRole: item.channelRole,
      groupId: item.groupId,
      collapsed: item.collapsed,
      color: item.color,
      outputTargetId: item.outputTargetId,
      sends: item.sends.map((send: { targetTrackId: string; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }) => ({ targetId: send.targetTrackId, amount: send.amount, tap: send.tap })),
      createdAt: timeField(existing, 'createdAt', timestamp),
      updatedAt: timestamp,
    }

    entities.push(createLocalProjectEntityRow(TRACK_ROW_KIND, row.id, row, timestamp))
  }

  const clipKeyById = new Map<string, string>()

  for (const item of snapshot.clips) {
    const existingValue = clips.get(item.id)?.value
    const existing = isJsonObject(existingValue) ? existingValue : undefined
    const source = item.source
    // V2 intentionally omits unavailable clip sources from the public
    // snapshot. That omission is not a source removal for the local model:
    // the entity row remains authoritative for local asset/capability
    // bindings and their metadata.
    const preserveExistingSource = source === undefined && item.midi === undefined

    const sourceAssetKey = source?.assetId
      ?? (preserveExistingSource
        ? stringField(existing, 'sourceAssetKey') ?? stringField(existing, 'sourceAssetId')
        : undefined)

    const sourceAssetId = source?.assetId
      ?? (preserveExistingSource
        ? stringField(existing, 'sourceAssetId') ?? stringField(existing, 'sourceAssetKey')
        : undefined)

    const sourceChanged = source !== undefined
      && stringField(existing, 'sourceAssetKey') !== source.assetId

    const row: TimelineClipRow = {
      ...existing,
      id: item.id,
      trackId: item.trackId,
      historyRef: historyRefFallbacks.get(item.id) ?? stringField(existing, 'historyRef') ?? item.id,
      name: item.name,
      startSec: item.startSec,
      duration: item.duration,
      color: item.color ?? (item.midi ? 'clip-midi' : 'clip-audio'),
      controlColorExplicit: item.color !== undefined,
      sourceAssetKey,
      sourceAssetId,
      sourceKind: source?.sourceKind ?? (preserveExistingSource ? audioSourceKindField(existing) : undefined),
      sourceDurationSec: source?.durationSec ?? (preserveExistingSource ? numberField(existing, 'sourceDurationSec') : undefined),
      sourceSampleRate: source?.sampleRate ?? (preserveExistingSource ? numberField(existing, 'sourceSampleRate') : undefined),
      sourceChannelCount: source?.channelCount ?? (preserveExistingSource ? numberField(existing, 'sourceChannelCount') : undefined),
      sampleUrl: sourceChanged ? undefined : stringField(existing, 'sampleUrl') ?? sampleUrlFallbacks.get(item.id),
      leftPadSec: item.leftPadSec,
      bufferOffsetSec: item.bufferOffsetSec,
      audioWarp: item.audioWarp,
      gain: item.gain,
      fades: item.fades,
      midi: localMidi(item.midi),
      midiOffsetBeats: item.midiOffsetBeats,
      createdAt: timeField(existing, 'createdAt', timestamp),
      updatedAt: timestamp,
    }

    entities.push(createLocalProjectEntityRow(CLIP_ROW_KIND, row.id, row, timestamp))
    clipKeyById.set(row.id, row.historyRef)
  }

  for (const locator of snapshot.locators) entities.push(createLocalProjectEntityRow(LOCATOR_ROW_KIND, locator.id, locator, timestamp))

  const freezes = new Map(readTrackFreezes(model.entities.filter((row) => row.kind === TRACK_FREEZE_ROW_KIND)).map((freeze) => [freeze.trackId, freeze]))

  for (const item of snapshot.trackFreezes) {
    entities.push(createLocalProjectEntityRow(
      TRACK_FREEZE_ROW_KIND,
      item.trackId,
      localTrackFreezeRecord(item, clipKeyById, freezes.get(item.trackId), timestamp),
      timestamp,
    ))
  }

  for (const item of snapshot.processors) {
    if (item.processor.kind === 'external-vst3') {
      const existingValue = externalProcessors.get(item.id)?.value
      let existingProcessor: ExternalProcessor | undefined

      if (existingValue === undefined) {
        existingProcessor = externalProcessorFallbacks.get(item.id)
      } else {
        const existing = parseExternalProcessorValue(parseExternalPluginJsonValue(existingValue))

        if (existing.success) existingProcessor = existing.data
      }

      if (!existingProcessor) {
        throw new Error(`External plugin row "${item.id}" is missing or corrupt.`)
      }

      const next: ExternalProcessor = {
        ...existingProcessor,
        parameterOverrides: item.processor.params.parameterOverrides,
        updatedAt: timestamp,
      }

      entities.push(createLocalProjectEntityRow(
        externalPluginEntityKind,
        item.id,
        next,
        timestamp,
      ))
      continue
    }

    const legacy = effects.get(item.id)

    if (
      item.processor.kind === 'instrument'
      && isJsonObject(legacy?.value)
      && legacy.value.effect === 'synth'
      && !migratedLegacySynthIds.has(item.id)
    ) continue
    const targetId = 'master' in item.target ? 'master' : item.target.trackId
    const kind = localProcessorKind(item.target, item.processor.kind)

    if (!kind) continue

    const instanceId = item.instanceId ?? (
      item.processor.kind === 'instrument' ? createInstrumentInstanceId() : createAudioEffectInstanceId()
    )

    const id = localEffectRowId(targetId, kind, item.processor.kind === 'instrument' || kind === 'arp' ? undefined : instanceId)
    const existing = legacy?.value

    const row: LocalEffectRow<JsonValue> = {
      ...existing,
      id,
      targetId,
      effect: kind,
      instanceId: item.instanceId === undefined ? undefined : instanceId,
      params: item.processor.params,
      index: item.index,
      updatedAt: timestamp,
    }

    entities.push(createLocalProjectEntityRow(EFFECT_ROW_KIND, id, { ...row, ...localEffectParamsVersionStamp(kind, row.params) }, timestamp))
  }

  for (const item of snapshot.automation) {
    const target: AutomationTarget = 'master' in item.target
      ? createAutomationTarget({ kind: 'master' }, item.effectInstanceId)
      : createAutomationTarget({ kind: 'track', trackId: item.target.trackId }, item.effectInstanceId)

    const id = automationTargetKey(target, item.parameterId)
    const existing = automation.get(id)?.value
    entities.push(createLocalProjectEntityRow(AUTOMATION_ROW_KIND, id, {
      ...existing,
      id,
      projectId: snapshot.project.id,
      target,
      targetKey: id,
      parameterId: item.parameterId,
      enabled: item.enabled,
      points: item.points,
      ...automationValuesVersionStamp(item.parameterId),
      updatedAt: timestamp,
    }, timestamp))
  }

  for (const item of snapshot.sidechains) {
    const id = localSidechainRouteRowId(item.targetTrackId, item.effectInstanceId)
    const existing = sidechains.get(id)?.value
    entities.push(createLocalProjectEntityRow(SIDECHAIN_ROW_KIND, id, {
      ...existing,
      sourceTrackId: item.sourceTrackId,
      targetTrackId: item.targetTrackId,
      effectInstanceId: item.effectInstanceId,
    }, timestamp))
  }

  const assetById = new Map([...model.assets, ...assetFallbacks.values()].map((asset) => [asset.id, asset]))

  const assetsById = new Map(model.assets
    .filter((asset) => !removedAssetIds.has(asset.id))
    .map((asset) => [asset.id, asset]))

  for (const item of snapshot.assets) {
    const existing = assetById.get(item.id)
    assetsById.set(item.id, {
      ...(existing ?? {
        storagePath: item.id,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }),
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      sourceKind: item.sourceKind,
      contentHash: item.contentSha256,
      durationSec: item.durationSec,
      sampleRate: item.sampleRate,
      channelCount: item.channelCount,
      folderId: item.folderId,
      updatedAt: item.updatedAt,
    })
  }

  const assets = Array.from(assetsById.values())
  const folderKeys = new Set<string>()

  const projectState = model.projectState.filter((row) => {
    if (row.key === LOCAL_CONTROL_PROJECT_METADATA_KEY || row.key === 'bpm' || row.key === 'loop' || row.key === 'projectMix' || row.key === LOCAL_MIDI_MAPPINGS_KEY) {
      return false
    }

    if (!row.key.startsWith('asset-folder:')) return true
    const value = parseLocalProjectStoredJsonValue(row.value)

    if (value === undefined || !parseLocalAssetFolderRow(value)) return true
    folderKeys.add(row.key)

    return false
  })

  projectState.push(
    {
      key: LOCAL_CONTROL_PROJECT_METADATA_KEY,
      value: {
        version: 1,
        name: snapshot.project.name,
        updatedAt: timestamp,
        timeSignature: snapshot.project.timeSignature,
      },
      updatedAt: timestamp,
    },
    { key: 'bpm', value: snapshot.project.tempoBpm, updatedAt: timestamp },
    { key: 'loop', value: snapshot.project.loop, updatedAt: timestamp },
    { key: 'projectMix', value: { masterVolume: snapshot.project.masterVolume }, updatedAt: timestamp },
    ...snapshot.assetFolders.map((folder) => {
      const key = localAssetFolderKey(folder.id)
      folderKeys.delete(key)

      return {
        key,
        value: {
          id: folder.id,
          name: folder.name,
          createdAt: folder.createdAt,
          updatedAt: folder.updatedAt,
        },
        updatedAt: folder.updatedAt,
      }
    }),
  )

  if (snapshot.midiMappings.length > 0) projectState.push(localMidiMappingsRow(snapshot.midiMappings, timestamp))

  return {
    entities,
    assets,
    projectState,
    replaced: {
      entities: replaceableEntities.map((row) => ({ kind: row.kind, id: row.id })),
      assets: Array.from(removedAssetIds),
      projectState: [
        ...model.projectState
          .filter((row) => row.key === LOCAL_CONTROL_PROJECT_METADATA_KEY || row.key === 'bpm' || row.key === 'loop' || row.key === 'projectMix' || row.key === LOCAL_MIDI_MAPPINGS_KEY)
          .map((row) => row.key),
        ...folderKeys,
      ],
    },
  }
}
