import { Show, type Component } from "solid-js";
import { granularAutomationKey, instrumentAutomationKey, type SynthParams, type TrackInstrumentParams } from "@daw-browser/shared";
import Arpeggiator from "~/components/effects/Arpeggiator";
import Synth from "~/components/effects/Synth";
import DrumRack from "~/components/effects/DrumRack";
import Sampler from "~/components/effects/Sampler";
import Granular from "~/components/effects/Granular";
import type { EffectsPanelInstrumentDevice } from "~/components/timeline/create-effects-panel-controller";
import { deviceCollapseIdentity, type createEffectsPanelDeviceCollapse } from "~/components/timeline/create-effects-panel-device-collapse";
import { EffectsPanelDeviceBoundary } from "~/components/timeline/EffectsPanelDeviceBoundary";
import { ParameterGestureProvider } from "~/components/effects/effect-parameter-interaction";

type EffectsPanelInstrumentSectionProps = {
  instrument: {
    state: EffectsPanelInstrumentDevice;
    canWrite: boolean;
  };
  targetId: string;
  projectId?: string;
  onPreviewNote: (trackId: string, pitch: number, velocity?: number, durSec?: number) => void;
  synthAutomationRangesByParameterId?: ReadonlyMap<string, { min: number; max: number }>;
  synthAutomationParameterIds?: ReadonlyMap<string, string>;
  synthAutomationDisplayParams?: SynthParams;
  // The active instrument as automation or a controller holds it, for the Sampler and Granular knobs.
  instrumentDisplay?: TrackInstrumentParams;
  onSelectInstrumentAutomationParameter?: (parameterId: string) => void;
  onManualSynthAutomationOverride?: (parameterId: string) => void;
  deviceCollapse: ReturnType<typeof createEffectsPanelDeviceCollapse>;
  onDeleteInstrument: () => void;
};

export const EffectsPanelInstrumentSection: Component<EffectsPanelInstrumentSectionProps> = (props) => (
  // Keyboard-local: Delete on a device here, such as the arpeggiator, which has no delete of its own, never reaches the track.
  <div
    class="flex h-full shrink-0 items-stretch gap-3"
    data-timeline-keyboard-local="true"
  >
    <Show when={props.instrument.state.arp.params()}>
      {(params) => (
        <EffectsPanelDeviceBoundary
          identity={deviceCollapseIdentity.arp(props.targetId)}
          canWrite={props.instrument.canWrite}
          collapse={props.deviceCollapse}
          menuItems={() => [
            { kind: "label", label: "Arpeggiator" },
            {
              kind: "item",
              label: params().enabled ? "Disable device" : "Enable device",
              disabled: !props.instrument.canWrite,
              onSelect: () => props.instrument.state.arp.toggle(!params().enabled),
            },
            {
              kind: "item",
              label: "Reset device",
              disabled: !props.instrument.canWrite,
              onSelect: props.instrument.state.arp.reset,
            },
          ]}
        >
          <ParameterGestureProvider owner={props.instrument.state.arp.gestureOwner}>
            <Arpeggiator
              params={params()}
              onChange={(updates) => {
                if (!props.instrument.canWrite) return;
                props.instrument.state.arp.change(updates);
              }}
              onToggleEnabled={(enabled) => {
                if (!props.instrument.canWrite) return;
                props.instrument.state.arp.toggle(enabled);
              }}
              onReset={() => {
                if (!props.instrument.canWrite) return;
                props.instrument.state.arp.reset();
              }}
              disabled={!props.instrument.canWrite}
            />
          </ParameterGestureProvider>
        </EffectsPanelDeviceBoundary>
      )}
    </Show>

    <Show when={props.instrument.state.drumRack.params()}>
      {(params) => (
        <EffectsPanelDeviceBoundary
          identity={deviceCollapseIdentity.instrument(props.instrument.state.activeInstrument()?.instanceId ?? "drum-rack")}
          canWrite={props.instrument.canWrite}
          collapse={props.deviceCollapse}
          onDelete={props.onDeleteInstrument}
          menuItems={() => [
            { kind: "label", label: "Drum Rack" },
            { kind: "item", label: "Reset device", disabled: !props.instrument.canWrite, onSelect: props.instrument.state.drumRack.reset },
          ]}
        >
          <ParameterGestureProvider owner={props.instrument.state.gestureOwner}>
            <DrumRack
              params={params()}
              targetId={props.targetId}
              projectId={props.projectId}
              onPreviewNote={props.onPreviewNote}
              canWrite={props.instrument.canWrite}
              onAssignSampleToPad={props.instrument.state.drumRack.assignSampleToPad}
              buffers={() => props.instrument.state.drumRack.buffers(props.targetId, params())}
              subscribeBuffers={props.instrument.state.drumRack.subscribeBuffers}
              nativeStatus={props.instrument.state.drumRack.nativeStatus()}
              error={props.instrument.state.drumRack.error()}
              onRetry={props.instrument.state.drumRack.retry}
              onReset={props.instrument.state.drumRack.reset}
              onUpdatePad={props.instrument.state.drumRack.updatePad}
              onUpdateInterpolation={props.instrument.state.drumRack.updateInterpolation}
            />
          </ParameterGestureProvider>
        </EffectsPanelDeviceBoundary>
      )}
    </Show>
    <Show when={props.instrument.state.sampler.params()}>
      {(params) => (
        <EffectsPanelDeviceBoundary
          identity={deviceCollapseIdentity.instrument(props.instrument.state.activeInstrument()?.instanceId ?? "sampler")}
          canWrite={props.instrument.canWrite}
          collapse={props.deviceCollapse}
          onDelete={props.onDeleteInstrument}
          menuItems={() => [
            { kind: "label", label: "Sampler" },
            { kind: "item", label: "Reset device", disabled: !props.instrument.canWrite, onSelect: props.instrument.state.sampler.reset },
          ]}
        >
          <ParameterGestureProvider owner={props.instrument.state.gestureOwner}>
            <Sampler
              onAutomationParameterTouch={(laneId) => props.onSelectInstrumentAutomationParameter?.(instrumentAutomationKey(props.targetId, props.instrument.state.activeInstrument()?.instanceId ?? "", laneId))}
              params={props.instrumentDisplay?.kind === "sampler" ? props.instrumentDisplay.params : params()}
              status={props.instrument.state.sampler.status()}
              buffers={() => props.instrument.state.sampler.buffers(props.targetId, params())}
              subscribeBuffers={props.instrument.state.sampler.subscribeBuffers}
              canWrite={props.instrument.canWrite}
              onAddZone={props.instrument.state.sampler.addZone}
              onRemoveZone={props.instrument.state.sampler.removeZone}
              onReset={props.instrument.state.sampler.reset}
              onRetryZone={props.instrument.state.sampler.retryZone}
              onUpdate={props.instrument.state.sampler.update}
              onUpdateZone={props.instrument.state.sampler.updateZone}
              onUpdateMode={props.instrument.state.sampler.updateMode}
            />
          </ParameterGestureProvider>
        </EffectsPanelDeviceBoundary>
      )}
    </Show>
    <Show when={props.instrument.state.granular.params()}>
      {(params) => (
        <EffectsPanelDeviceBoundary
          identity={deviceCollapseIdentity.instrument(props.instrument.state.activeInstrument()?.instanceId ?? "granular")}
          canWrite={props.instrument.canWrite}
          collapse={props.deviceCollapse}
          onDelete={props.onDeleteInstrument}
          menuItems={() => [
            { kind: "label", label: "Granular" },
            { kind: "item", label: "Reset device", disabled: !props.instrument.canWrite, onSelect: props.instrument.state.granular.reset },
          ]}
        >
          <ParameterGestureProvider owner={props.instrument.state.gestureOwner}>
            <Granular
              onAutomationParameterTouch={(laneId) => props.onSelectInstrumentAutomationParameter?.(granularAutomationKey(props.targetId, props.instrument.state.activeInstrument()?.instanceId ?? "", laneId))}
              params={props.instrumentDisplay?.kind === "granular" ? props.instrumentDisplay.params : params()}
              status={props.instrument.state.granular.status()}
              canWrite={props.instrument.canWrite}
              onReset={props.instrument.state.granular.reset}
              onRetry={props.instrument.state.granular.retry}
              onUpdate={props.instrument.state.granular.update}
            />
          </ParameterGestureProvider>
        </EffectsPanelDeviceBoundary>
      )}
    </Show>

    <Show when={props.instrument.state.synth.params()}>
      {(params) => (
        <EffectsPanelDeviceBoundary
          identity={deviceCollapseIdentity.instrument(props.instrument.state.synth.instanceId() ?? "synth")}
          canWrite={props.instrument.canWrite}
          collapse={props.deviceCollapse}
          onDelete={props.onDeleteInstrument}
          menuItems={() => [
            { kind: "label", label: "Synth" },
            { kind: "item", label: "Reset device", disabled: !props.instrument.canWrite, onSelect: props.instrument.state.synth.reset },
          ]}
        >
          <ParameterGestureProvider owner={props.instrument.state.gestureOwner}>
            <Synth
              instanceId={props.instrument.state.synth.instanceId()}
              params={props.synthAutomationDisplayParams ?? params()}
              onChange={(updates) => {
                if (!props.instrument.canWrite) return;
                props.instrument.state.synth.change(updates);
              }}
              onReset={() => {
                if (!props.instrument.canWrite) return;
                props.instrument.state.synth.reset();
              }}
              disabled={!props.instrument.canWrite}
              automationRangesByParameterId={props.synthAutomationRangesByParameterId}
              onAutomationParameterTouch={(parameterId) => {
                const automationParameterId = props.synthAutomationParameterIds?.get(parameterId)

                if (automationParameterId) props.onSelectInstrumentAutomationParameter?.(automationParameterId)
              }}
              onManualAutomationOverride={(parameterId) => {
                const automationParameterId = props.synthAutomationParameterIds?.get(parameterId)

                if (automationParameterId) props.onManualSynthAutomationOverride?.(automationParameterId)
              }}
            />
          </ParameterGestureProvider>
        </EffectsPanelDeviceBoundary>
      )}
    </Show>
  </div>
);
