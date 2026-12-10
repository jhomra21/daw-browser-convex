import type { DeliveryRegistration, LiveProcessorEditIdentity, ProcessorDelivery, PublicationJoin } from "~/lib/live-processor-control";
import type { PlaybackAcceptanceObserver } from "~/lib/desktop/acceptance-observer"
import { type Component, Show, Loading, createEffect, lazy } from 'solid-js'
import { Button } from '~/components/ui/button'
import type { DeviceTapSource } from '~/components/effects/device-signal'
import type { AudioEngine, EngineDisposition, SpectrumFrame } from '@daw-browser/audio-engine/audio-engine'
import { isLocalId, type AutomationEnvelope, type SpectrumSettings, type TrackInstrumentParams } from '@daw-browser/shared'
import { ExportProvider } from '~/context/export'
import ExportProgressOverlay from '~/components/export/ExportProgressOverlay'
import MidiClipEditor from '~/components/midi/MidiClipEditor'
import type { MidiEditorNote } from '~/lib/midi-editor-grid'
import EffectsPanel from '~/components/timeline/EffectsPanel'
import SampleDetailPanel from '~/components/timeline/SampleDetailPanel'
import TimelineBottomPanelFooter from '~/components/timeline/TimelineBottomPanelFooter'
import TimelineBottomPanelShell, { type TimelineBottomPanelShellControls } from '~/components/timeline/TimelineBottomPanelShell'
import ExportDialog from '~/components/timeline/ExportDialog'
import { frozenClipLockReason } from '~/lib/freeze/frozen-clip-lock'
import type { OptimisticGrantWrite } from '~/lib/optimistic-grant-scope'
import type { DeviceRef, EffectParamsCommitOptions, EffectParamsCommitPayload, EffectType } from '~/lib/undo/types'
import type { NativeBuiltInParameterPayload } from '~/lib/processor-edit-semantics'
import type { BpmDetectionService } from '~/lib/bpm-detection-service'
import type { Clip, ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'
import type { ExternalProcessor } from '@daw-browser/external-plugins'
import type { TimelineDeviceInsertActions } from '~/lib/timeline-device-insert-actions'
import type { TimelineEditIntent } from '~/hooks/timeline-playback-types'
import type { EffectsPanelAudioEffects, EffectsPanelExportSnapshot } from '~/components/timeline/create-effects-panel-controller'
import type { ExportQueue } from '~/lib/export/export-queue'
import type { TimelineExportService } from '~/lib/export/timeline-export-service'
import type { createDrumRackBufferSync } from '~/lib/drum-rack-buffer-sync'
import type { createSamplerBufferSync, NativeInstrumentRetryIdentity } from '~/lib/sampler-buffer-sync'
import type { AudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import type { NativeVstParameterQueue } from '~/lib/desktop/native-vst-parameter-queue'

const SharedChat = lazy(() => import('~/components/SharedChat'))

export type TimelinePanelsProps = {
  exportQueue: ExportQueue
  exportService: TimelineExportService
  chat: {
    bottomOffsetPx: number
    sharedChatOpen: boolean
    projectId?: string
    userId?: string
    toggleSharedChat: () => void
    closeSharedChat: () => void
  }
  effectsPanel: {
    acceptance?: PlaybackAcceptanceObserver
    isOpen: boolean
    showOpenButton: boolean
    shell: TimelineBottomPanelShellControls
    clipTab: {
      canOpen: boolean
      onOpen: () => void
    }
    selectedFXTarget: Track['id'] | 'master'
    tracks: Track[]
    sidechainRoutes: ExternalSidechainRoute[]
    playheadSec: number
    projectId?: string
    userId?: string
    audioEngine: AudioEngine
    samplerBufferSync: ReturnType<typeof createSamplerBufferSync>
    drumRackBufferSync: ReturnType<typeof createDrumRackBufferSync>
    retryNativeInstrumentPreparation?: (identity: NativeInstrumentRetryIdentity) => Promise<void>
    spectrumProvider?: (targetId: string, listener: (frame: SpectrumFrame | null) => void, settings: SpectrumSettings) => () => void
    deviceTap: DeviceTapSource
    canWriteTrackRouting: (trackId: Track['id']) => boolean
    grantClipWrite: OptimisticGrantWrite
    onSelectClip: (trackId: Track['id'], clipId: string, startSec: number) => void
    insertLocalClip: (trackId: Track['id'], clip: Clip) => void
    onClose: () => void
    onOpen: () => void
    onEffectParamsCommitted: <Effect extends EffectType>(payload: EffectParamsCommitPayload<Effect>, projectId?: string, options?: EffectParamsCommitOptions) => void
    onStructuralPlaybackChange?: (targetId: Track['id'], next: TrackInstrumentParams | undefined, edit?: LiveProcessorEditIdentity) => Promise<void>
    usesLegacyAudioEngine: () => boolean
    projectGeneration?: () => number
    allocateProcessorEdit?: (payload: NativeBuiltInParameterPayload) => LiveProcessorEditIdentity | undefined
    deliverProcessor?: (edit: LiveProcessorEditIdentity, gesture?: ProcessorDelivery["gesture"]) => DeliveryRegistration
    applyPortableProcessor?: (edit: LiveProcessorEditIdentity) => Promise<EngineDisposition | undefined>
    joinPublication?: (join: PublicationJoin) => DeliveryRegistration
    onPreviewNote: (trackId: string, pitch: number, velocity?: number, durSec?: number) => void
    onEffectInstanceParamsReplayChange?: (replay: EffectsPanelAudioEffects['replayInstanceParams'] | undefined) => void
    onLocalSaveFailed?: (projectId: string, message: string) => void
    onEffectError?: (title: string, message: string) => void
    onDeleteDevice?: (targetId: Track['id'] | 'master', device: DeviceRef) => Promise<boolean>
    onDevicesInserted?: (targetId: Track['id'] | 'master', devices: DeviceRef[]) => void
    onDeleteExternalDevice?: (instanceId: string) => Promise<void>
    onDeviceInsertActionsChange?: (actions: TimelineDeviceInsertActions) => void
    onExportSnapshotChange?: (snapshot: EffectsPanelExportSnapshot | undefined) => void
    onEffectChainElementChange?: (element: HTMLElement | undefined) => void
    autoOpenExternalProcessorId?: string
    onExternalProcessorAutoOpenHandled?: (instanceId: string) => void
    onExternalProcessorUpdated?: (
      processor: ExternalProcessor,
      previous: ExternalProcessor,
      intent?: TimelineEditIntent,
    ) => void
    captureStructuralPlaybackIntent?: () => TimelineEditIntent
    onMixedReorderCommitted?: (intent?: TimelineEditIntent) => void
    automationEnvelopes?: AutomationEnvelope[]
    evaluatedValuesByTargetKey?: ReadonlyMap<string, number>
    onSelectAutomationParameter?: (targetKey: Track['id'] | 'master', parameterId: string, effectInstanceId?: string) => void
    onManualAutomationOverride?: (targetKey: Track['id'] | 'master', parameterId: string, effectInstanceId?: string) => void
    enqueueNativeVstParameter?: NativeVstParameterQueue["enqueue"]
    requestNativeVstStateCapture?: (instanceId: string) => void
  }
  sampleDetailPanel: {
    isOpen: boolean
    selectedClip?: Clip<AudioBuffer>
    projectBpm: number
    audioEngine: AudioEngine
    bpmDetection: BpmDetectionService
    ensureClipBuffer: (clipId: string, sampleUrl?: string) => Promise<void>
    resolveAudioSource: AudioPcmSourceResolver
    canWriteClip: (clipId: string) => boolean
    onChange: (clip: Clip, audioWarp: NonNullable<Clip['audioWarp']>) => Promise<boolean> | boolean | void
    onGainChange: (clip: Clip, gain: number) => Promise<boolean> | boolean | void
    onMarkerDragStateChange?: (dragging: boolean) => void
    shell: TimelineBottomPanelShellControls
    onClose: () => void
    onHide: () => void
  }
  midiClipPanel: {
    isOpen: boolean
    clip?: Clip<AudioBuffer>
    bpm: number
    gridDenominator: number
    trackId?: Track['id']
    userId?: string
    projectId?: string
    canWriteClip: (clipId: string) => boolean
    onAuditionNote: (trackId: string, pitch: number, velocity?: number, durSec?: number) => void
    midiKeyboard: { isActive: (pitch: number) => boolean }
    onLocalMidiSaved: (clipId: string, midi: Clip['midi']) => void
    onNotesEdited: (clipId: string, from: MidiEditorNote[], to: MidiEditorNote[]) => void
    onNoteDragStateChange: (dragging: boolean) => void
    shell: TimelineBottomPanelShellControls
    onClose: () => void
    onHide: () => void
  }
  exportDialog: {
    isOpen: boolean
    getTracks: () => Track[]
    selectedTrackIds: readonly string[]
    bpm: number
    masterVolume: number
    loopEnabled: boolean
    loopStartSec: number
    loopEndSec: number
    projectId?: string
    userId?: string
    sidechainRoutes: ExternalSidechainRoute[]
    ensureClipBuffer: (clipId: string, sampleUrl?: string) => Promise<void>
    onClose: () => void
  }
}

type TimelinePanelsContainerProps = {
  panels: TimelinePanelsProps
}

const TimelinePanels: Component<TimelinePanelsContainerProps> = (props) => {
  const panels = () => props.panels

  const canUseSharedChat = () => {
    const projectId = panels().chat.projectId

    return Boolean(projectId && !isLocalId('project', projectId))
  }

  createEffect(
    () => {
      const chat = panels().chat

      return !canUseSharedChat() && chat.sharedChatOpen ? chat : undefined
    },
    (chat) => {
      chat?.closeSharedChat()
    },
  )

  return (
    <ExportProvider queue={panels().exportQueue} service={panels().exportService}>
      <Show when={canUseSharedChat()}>
        <Button
          variant="outline"
          size="sm"
          class="fixed left-4 z-40 h-8 bg-muted text-foreground hover:bg-secondary"
          style={{ bottom: `${panels().chat.bottomOffsetPx}px` }}
          aria-label="Toggle Room Chat"
          onClick={panels().chat.toggleSharedChat}
        >
          Room Chat
        </Button>
      </Show>

      <Show when={canUseSharedChat() && panels().chat.sharedChatOpen}>
        <Loading fallback={null}>
          <SharedChat
            isOpen={panels().chat.sharedChatOpen}
            onClose={panels().chat.closeSharedChat}
            projectId={panels().chat.projectId}
            userId={panels().chat.userId}
            bottomOffsetPx={panels().chat.bottomOffsetPx}
          />
        </Loading>
      </Show>

      <EffectsPanel
        acceptance={panels().effectsPanel.acceptance}
        isOpen={panels().effectsPanel.isOpen}
        showOpenButton={panels().effectsPanel.showOpenButton}
        shell={panels().effectsPanel.shell}
        clipTab={panels().effectsPanel.clipTab}
        selectedFXTarget={panels().effectsPanel.selectedFXTarget}
        tracks={panels().effectsPanel.tracks}
        sidechainRoutes={panels().effectsPanel.sidechainRoutes}
        onClose={panels().effectsPanel.onClose}
        onOpen={panels().effectsPanel.onOpen}
        audioEngine={panels().effectsPanel.audioEngine}
        samplerBufferSync={panels().effectsPanel.samplerBufferSync}
        drumRackBufferSync={panels().effectsPanel.drumRackBufferSync}
        retryNativeInstrumentPreparation={panels().effectsPanel.retryNativeInstrumentPreparation}
        spectrumProvider={panels().effectsPanel.spectrumProvider}
        deviceTap={panels().effectsPanel.deviceTap}
        projectId={panels().effectsPanel.projectId}
        userId={panels().effectsPanel.userId}
        canWriteTrackRouting={panels().effectsPanel.canWriteTrackRouting}
        grantClipWrite={panels().effectsPanel.grantClipWrite}
        playheadSec={panels().effectsPanel.playheadSec}
        onSelectClip={panels().effectsPanel.onSelectClip}
        insertLocalClip={panels().effectsPanel.insertLocalClip}
        onEffectParamsCommitted={panels().effectsPanel.onEffectParamsCommitted}
        onStructuralPlaybackChange={panels().effectsPanel.onStructuralPlaybackChange}
        usesLegacyAudioEngine={panels().effectsPanel.usesLegacyAudioEngine}
        projectGeneration={panels().effectsPanel.projectGeneration}
        allocateProcessorEdit={panels().effectsPanel.allocateProcessorEdit}
        deliverProcessor={panels().effectsPanel.deliverProcessor}
        applyPortableProcessor={panels().effectsPanel.applyPortableProcessor}
        joinPublication={panels().effectsPanel.joinPublication}
        onPreviewNote={panels().effectsPanel.onPreviewNote}
        onEffectInstanceParamsReplayChange={panels().effectsPanel.onEffectInstanceParamsReplayChange}
        onLocalSaveFailed={panels().effectsPanel.onLocalSaveFailed}
        onEffectError={panels().effectsPanel.onEffectError}
        onDeleteDevice={panels().effectsPanel.onDeleteDevice}
        onDevicesInserted={panels().effectsPanel.onDevicesInserted}
        onDeleteExternalDevice={panels().effectsPanel.onDeleteExternalDevice}
        onDeviceInsertActionsChange={panels().effectsPanel.onDeviceInsertActionsChange}
        onExportSnapshotChange={panels().effectsPanel.onExportSnapshotChange}
        onEffectChainElementChange={panels().effectsPanel.onEffectChainElementChange}
        autoOpenExternalProcessorId={panels().effectsPanel.autoOpenExternalProcessorId}
        onExternalProcessorAutoOpenHandled={panels().effectsPanel.onExternalProcessorAutoOpenHandled}
        onExternalProcessorUpdated={panels().effectsPanel.onExternalProcessorUpdated}
        captureStructuralPlaybackIntent={panels().effectsPanel.captureStructuralPlaybackIntent}
        onMixedReorderCommitted={panels().effectsPanel.onMixedReorderCommitted}
        automationEnvelopes={panels().effectsPanel.automationEnvelopes}
        evaluatedValuesByTargetKey={panels().effectsPanel.evaluatedValuesByTargetKey}
        onSelectAutomationParameter={panels().effectsPanel.onSelectAutomationParameter}
        onManualAutomationOverride={panels().effectsPanel.onManualAutomationOverride}
        enqueueNativeVstParameter={panels().effectsPanel.enqueueNativeVstParameter}
        requestNativeVstStateCapture={panels().effectsPanel.requestNativeVstStateCapture}
      />

      <Show when={panels().sampleDetailPanel.isOpen && panels().sampleDetailPanel.selectedClip}>
        {(clip) => (
          <SampleDetailPanel
            clip={clip()}
            projectBpm={panels().sampleDetailPanel.projectBpm}
            audioEngine={panels().sampleDetailPanel.audioEngine}
            bpmDetection={panels().sampleDetailPanel.bpmDetection}
            ensureClipBuffer={panels().sampleDetailPanel.ensureClipBuffer}
            resolveAudioSource={panels().sampleDetailPanel.resolveAudioSource}
            canWriteClip={panels().sampleDetailPanel.canWriteClip}
            lockedReason={frozenClipLockReason(panels().effectsPanel.tracks, clip().id)}
            onWarpChange={panels().sampleDetailPanel.onChange}
            onGainChange={panels().sampleDetailPanel.onGainChange}
            onMarkerDragStateChange={panels().sampleDetailPanel.onMarkerDragStateChange}
            shell={panels().sampleDetailPanel.shell}
            onClose={panels().sampleDetailPanel.onClose}
            onHide={panels().sampleDetailPanel.onHide}
          />
        )}
      </Show>

      <Show when={panels().midiClipPanel.isOpen && panels().midiClipPanel.clip}>
        {(clip) => (
          <TimelineBottomPanelShell
            controls={panels().midiClipPanel.shell}
            resizeLabel="Resize MIDI clip panel"
            footer={
              <TimelineBottomPanelFooter
                activeTab="clip"
                toggleLabel="Hide"
                onEffectsTabClick={panels().midiClipPanel.onClose}
                onToggle={panels().midiClipPanel.onHide}
              />
            }
          >
            <Show
              when={frozenClipLockReason(panels().effectsPanel.tracks, clip().id)}
              fallback={
                <MidiClipEditor
                  clipId={clip().id}
                  clipName={clip().name || 'Clip'}
                  bpm={panels().midiClipPanel.bpm}
                  gridDenominator={panels().midiClipPanel.gridDenominator}
                  clipDurationSec={clip().duration}
                  midi={clip().midi}
                  userId={panels().midiClipPanel.userId}
                  projectId={panels().midiClipPanel.projectId}
                  canWrite={panels().midiClipPanel.canWriteClip(clip().id)}
                  onAuditionNote={panels().midiClipPanel.onAuditionNote}
                  midiKeyboard={panels().midiClipPanel.midiKeyboard}
                  onLocalMidiSaved={panels().midiClipPanel.onLocalMidiSaved}
                  onNotesEdited={panels().midiClipPanel.onNotesEdited}
                  onNoteDragStateChange={panels().midiClipPanel.onNoteDragStateChange}
                  trackId={panels().midiClipPanel.trackId}
                />
              }
            >
              {(reason) => (
                <div data-frozen-clip-lock class="flex h-full items-center justify-center bg-timeline-background/70 px-3 text-xs text-muted-foreground">{reason()}</div>
              )}
            </Show>
          </TimelineBottomPanelShell>
        )}
      </Show>

      <Show when={panels().exportDialog.isOpen}>
        <ExportDialog
          isOpen={panels().exportDialog.isOpen}
          onClose={panels().exportDialog.onClose}
          getTracks={panels().exportDialog.getTracks}
          selectedTrackIds={panels().exportDialog.selectedTrackIds}
          bpm={panels().exportDialog.bpm}
          masterVolume={panels().exportDialog.masterVolume}
          loopEnabled={panels().exportDialog.loopEnabled}
          loopStartSec={panels().exportDialog.loopStartSec}
          loopEndSec={panels().exportDialog.loopEndSec}
          projectId={panels().exportDialog.projectId}
          userId={panels().exportDialog.userId}
          sidechainRoutes={panels().exportDialog.sidechainRoutes}
          ensureClipBuffer={panels().exportDialog.ensureClipBuffer}
        />
      </Show>
      <Show when={!panels().exportDialog.isOpen}>
        <ExportProgressOverlay />
      </Show>
    </ExportProvider>
  )
}

export default TimelinePanels
