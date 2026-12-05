import type { ControlActionV1, ProjectSnapshotV2 } from '@daw-browser/control'
import {
  AUDIO_EFFECT_PARAMS_VERSION,
  automationTargetKey,
  createAutomationTarget,
  isAudioEffectKind,
  rebaseInstrumentAutomationParameter,
} from '@daw-browser/shared'
import { convexApi } from '~/lib/convex'
import { localSidechainRouteRowId } from '~/lib/local-effects'
import { createProjectControlClient } from '~/lib/project-control-client'
import type { CloudMoveConvex } from './execute'
import { writeMasterChain } from './master-effects'
import type { CloudMoveStep } from './plan'

export type CloudMoveStepContext = {
  convex: CloudMoveConvex
  name: string
  /** The local project as the canonical snapshot reads it: the source of every row the planner does not carry. */
  local: ProjectSnapshotV2
  cloudProjectId: string
  ids: { tracks: Map<string, string>; clips: Map<string, string>; assets: Map<string, string> }
  steps: readonly CloudMoveStep[]
  /** Records one created track or clip so a resume finds it. */
  mapped: (kind: 'track' | 'clip', localId: string, cloudId: string) => Promise<void>
  uploadAsset: (step: CloudMoveStep) => Promise<void>
}

const mappedId = (ids: ReadonlyMap<string, string>, localId: string, what: string) => {
  const cloudId = ids.get(localId)

  if (cloudId === undefined) throw new Error(`The move has no cloud ${what} for ${localId}.`)

  return cloudId
}

const stepTrack = (step: CloudMoveStep) => {
  if (!step.track) throw new Error(`Step ${step.kind} has no track row.`)

  return step.track
}

const found = <Row>(row: Row | undefined, what: string) => {
  if (row === undefined) throw new Error(`The local project has no ${what}.`)

  return row
}

const createTrack = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const track = stepTrack(step)

  if (context.ids.tracks.has(track.id)) return

  const cloudId = await context.convex.mutation(convexApi.tracks.serverCreate, {
    projectId: context.cloudProjectId,
    name: track.name,
    kind: track.kind,
    channelRole: track.channelRole,
    collapsed: track.collapsed,
    color: track.color,
    operationId: step.operationId,
  })

  if (!cloudId) throw new Error(`The cloud refused to create track ${track.name}.`)
  await context.mapped('track', track.id, cloudId)
}

// One write of every track's place: index, group and output. It needs all tracks, so it runs once after they exist.
const layoutTracks = async (context: CloudMoveStepContext) => {
  const tracks = context.steps.flatMap((step) => (step.kind === 'track.create' && step.track ? [step.track] : []))
    .sort((left, right) => left.index - right.index || left.id.localeCompare(right.id))

  await context.convex.mutation(convexApi.tracks.serverReorderAndGroup, {
    updates: tracks.map((track, index) => ({
      trackId: mappedId(context.ids.tracks, track.id, 'track'),
      index,
      groupId: track.groupId === undefined ? null : mappedId(context.ids.tracks, track.groupId, 'track'),
      outputTargetId: track.outputTargetId === undefined ? null : mappedId(context.ids.tracks, track.outputTargetId, 'track'),
    })),
  })
}

const createClip = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const localId = step.localId ?? ''

  if (context.ids.clips.has(localId)) return
  const clip = found(context.local.clips.find((candidate) => candidate.id === localId), `clip ${localId}`)

  const cloudId = await context.convex.mutation(convexApi.clips.serverCreate, {
    projectId: context.cloudProjectId,
    trackId: mappedId(context.ids.tracks, clip.trackId, 'track'),
    startSec: clip.startSec,
    duration: clip.duration,
    name: clip.name,
    assetKey: clip.source && mappedId(context.ids.assets, clip.source.assetId, 'asset'),
    sourceKind: clip.source?.sourceKind,
    durationSec: clip.source?.durationSec,
    sampleRate: clip.source?.sampleRate,
    channelCount: clip.source?.channelCount,
    leftPadSec: clip.leftPadSec,
    bufferOffsetSec: clip.bufferOffsetSec,
    midiOffsetBeats: clip.midiOffsetBeats,
    audioWarp: clip.audioWarp,
    gain: clip.gain,
    fades: clip.fades,
    color: clip.color,
    midi: clip.midi,
    operationId: step.operationId,
  })

  if (!cloudId) throw new Error(`The cloud refused to create clip ${clip.name}.`)
  await context.mapped('clip', localId, cloudId)
}

const restoreChain = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const trackId = step.localId ?? ''

  const chain = context.local.processors.filter((processor) => 'trackId' in processor.target && processor.target.trackId === trackId)
    .sort((left, right) => left.index - right.index)

  const audioEffects = chain.flatMap(({ processor, instanceId }) => (
    isAudioEffectKind(processor.kind) && instanceId !== undefined
      ? [{ id: instanceId, kind: processor.kind, params: processor.params, paramsVersion: AUDIO_EFFECT_PARAMS_VERSION[processor.kind] }]
      : []
  ))

  const instrument = chain.flatMap(({ processor }) => (processor.kind === 'instrument' ? [processor.params] : []))[0]
  const arpeggiator = chain.flatMap(({ processor }) => (processor.kind === 'arpeggiator' ? [processor.params] : []))[0]

  await context.convex.mutation(convexApi.effects.serverRestoreChain, {
    projectId: context.cloudProjectId,
    trackId: mappedId(context.ids.tracks, trackId, 'track'),
    audioEffects,
    instrument,
    arpeggiator,
    operationId: step.operationId,
  })
}

const masterChain = (context: CloudMoveStepContext) => writeMasterChain(
  context.convex,
  context.cloudProjectId,
  context.local.processors.filter((processor) => 'master' in processor.target).sort((left, right) => left.index - right.index).flatMap(({ processor, instanceId }) => (
    isAudioEffectKind(processor.kind) && instanceId !== undefined ? [{ instanceId, kind: processor.kind, params: processor.params }] : []
  )),
)

// Volume, mute/solo and routing are separate writers. Each one writes the value it is given, so a repeat changes nothing.
const mixTrack = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const track = stepTrack(step)
  const trackId = mappedId(context.ids.tracks, track.id, 'track')

  await context.convex.mutation(convexApi.tracks.serverSetVolume, { trackId, volume: track.volume })
  await context.convex.mutation(convexApi.tracks.serverSetMix, { trackId, muted: track.muted, soloed: track.soloed })

  await context.convex.mutation(convexApi.tracks.serverSetRouting, {
    trackId,
    outputTargetId: track.outputTargetId === undefined ? null : mappedId(context.ids.tracks, track.outputTargetId, 'track'),
    sends: track.sends.map((send) => ({ ...send, targetId: mappedId(context.ids.tracks, send.targetId, 'track') })),
  })
}

const setSidechain = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const route = found(
    context.local.sidechains.find((candidate) => localSidechainRouteRowId(candidate.targetTrackId, candidate.effectInstanceId) === step.localId),
    `sidechain ${step.localId}`,
  )

  await context.convex.mutation(convexApi.tracks.serverSetSidechainRoute, {
    projectId: context.cloudProjectId,
    sourceTrackId: mappedId(context.ids.tracks, route.sourceTrackId, 'track'),
    targetTrackId: mappedId(context.ids.tracks, route.targetTrackId, 'track'),
    effectInstanceId: route.effectInstanceId,
  })
}

const setAutomation = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const envelope = found(
    context.local.automation.find((candidate) => {
      const owner = 'trackId' in candidate.target ? { kind: 'track' as const, trackId: candidate.target.trackId } : { kind: 'master' as const }

      return automationTargetKey(createAutomationTarget(owner, candidate.effectInstanceId), candidate.parameterId) === step.localId
    }),
    `automation envelope ${step.localId}`,
  )

  const trackId = 'trackId' in envelope.target ? mappedId(context.ids.tracks, envelope.target.trackId, 'track') : undefined

  await context.convex.mutation(convexApi.automation.serverSetEnvelope, {
    projectId: context.cloudProjectId,
    targetKind: trackId === undefined ? 'master' : 'track',
    trackId,
    effectInstanceId: envelope.effectInstanceId,
    parameterId: trackId === undefined ? envelope.parameterId : rebaseInstrumentAutomationParameter(trackId, envelope.parameterId),
    enabled: envelope.enabled,
    points: envelope.points,
    updatedAt: Date.now(),
  })
}

const controlOf = (context: CloudMoveStepContext) => createProjectControlClient({ projectId: context.cloudProjectId, convexClient: context.convex, convexApi })

// MIDI mappings go through the control path, which resolves the target and the processor. A mapping already in the cloud is kept,
// because adding the same id twice is an error.
const addMidiMapping = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const control = controlOf(context)
  const before = await control.snapshotV2()

  if (before.midiMappings.some((mapping) => mapping.id === step.localId)) return
  const mapping = found(context.local.midiMappings.find((candidate) => candidate.id === step.localId), `MIDI mapping ${step.localId}`)
  const trackId = 'trackId' in mapping.target ? mappedId(context.ids.tracks, mapping.target.trackId, 'track') : undefined
  const instanceId = mapping.target.processorInstanceId
  const processor = instanceId === undefined ? undefined : before.processors.find((candidate) => candidate.instanceId === instanceId)

  if (instanceId !== undefined && !processor) throw new Error(`MIDI mapping ${mapping.id} points at a processor that is not in the cloud project.`)

  const action: ControlActionV1 = {
    kind: 'midi.mapping.add',
    mapping: {
      id: mapping.id,
      source: mapping.source,
      target: trackId === undefined ? { kind: 'master' } : { kind: 'track', track: { source: 'persisted', id: trackId } },
      effect: processor && { source: 'persisted', id: processor.id },
      parameterId: trackId === undefined ? mapping.target.parameterId : rebaseInstrumentAutomationParameter(trackId, mapping.target.parameterId),
      outputMin: mapping.outputMin,
      outputMax: mapping.outputMax,
    },
  }

  const request = { version: 'v1' as const, projectId: context.cloudProjectId, expectedRevision: before.project.revision, actions: [action] }

  await control.previewV1(request)
  await control.commitV1({ ...request, idempotencyKey: step.operationId })
}

// Locators go through the control path like MIDI mappings. One already in the cloud is kept, because adding the same id twice is an error.
const addLocator = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const control = controlOf(context)
  const before = await control.snapshotV2()

  if (before.locators.some((locator) => locator.id === step.localId)) return
  const locator = found(context.local.locators.find((candidate) => candidate.id === step.localId), `locator ${step.localId}`)
  const request = { version: 'v1' as const, projectId: context.cloudProjectId, expectedRevision: before.project.revision, actions: [{ kind: 'locator.add' as const, locator }] }

  await control.previewV1(request)
  await control.commitV1({ ...request, idempotencyKey: step.operationId })
}

// A freeze is begun and committed on the server, which computes the fingerprints from the cloud rows itself. The move does not use
// the control action 'track.freeze.set': that action needs the local fingerprints, and those hash local ids and sample hashes.
// Both writers repeat safely: begin with the same freeze id answers the same session, and a frozen track is skipped before it.
const setFreeze = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const freeze = found(context.local.trackFreezes.find((candidate) => candidate.trackId === step.localId), `freeze of ${step.localId}`)
  const trackId = mappedId(context.ids.tracks, freeze.trackId, 'track')

  if ((await controlOf(context).snapshotV2()).trackFreezes.some((candidate) => candidate.trackId === trackId && candidate.id === freeze.id)) return
  await context.convex.mutation(convexApi.trackFreezes.begin, { projectId: context.cloudProjectId, trackId, freezeId: freeze.id, renderedBpm: freeze.renderedBpm, renderedWith: freeze.renderedWith })

  await context.convex.mutation(convexApi.trackFreezes.commit, {
    projectId: context.cloudProjectId,
    trackId,
    freezeId: freeze.id,
    segments: freeze.segments.map(({ assetId, ...segment }) => ({ ...segment, assetKey: mappedId(context.ids.assets, assetId, 'asset') })),
    windows: freeze.windows,
    clipWindows: Object.entries(freeze.clipWindowIds).map(([clipId, windowId]) => ({ clipKey: mappedId(context.ids.clips, clipId, 'clip'), windowId })),
  })
}

/** Performs one planned step against Convex. Every case reads the cloud or writes a value that converges, so a repeat is safe. */
export const runCloudMoveStep = async (context: CloudMoveStepContext, step: CloudMoveStep) => {
  const { convex, cloudProjectId: projectId, local } = context

  switch (step.kind) {
    case 'project.create':
      await convex.mutation(convexApi.projects.createOwnedRoom, { projectId, name: context.name, importPending: true })

      return
    case 'project.settings':
      await convex.mutation(convexApi.projects.setTimelineSettings, {
        projectId,
        tempoBpm: local.project.tempoBpm,
        timeSignatureNumerator: local.project.timeSignature.numerator,
        timeSignatureDenominator: local.project.timeSignature.denominator,
        loopEnabled: local.project.loop.enabled,
        loopStartSec: local.project.loop.startSec,
        loopEndSec: local.project.loop.endSec,
      })

      return
    case 'master.volume':
      await convex.mutation(convexApi.projectMixerSettings.setMasterVolume, { projectId, volume: local.project.masterVolume })

      return
    case 'asset.upload':
      return await context.uploadAsset(step)
    case 'track.create':
      return await createTrack(context, step)
    case 'track.layout':
      return await layoutTracks(context)
    case 'clip.create':
      return await createClip(context, step)
    case 'effects.restoreChain':
      return await restoreChain(context, step)
    case 'master.effects':
      return await masterChain(context)
    case 'track.mix':
      return await mixTrack(context, step)
    case 'sidechain.set':
      return await setSidechain(context, step)
    case 'automation.set':
      return await setAutomation(context, step)
    case 'midi.mapping':
      return await addMidiMapping(context, step)
    case 'locator.add':
      return await addLocator(context, step)
    case 'freeze.set':
      return await setFreeze(context, step)
    case 'verify':
      return
  }
}
