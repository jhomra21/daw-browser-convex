import { createSignal, Match, Switch } from 'solid-js'
import {
  assignSampleToDrumRackPad, createDefaultArpeggiatorParams, createDefaultAutoFilterParams, createDefaultAutoPanParams, createDefaultChorusParams,
  createDefaultCompressorParams, createDefaultDelayParams, createDefaultDrumRackParams, createDefaultEnsembleParams, createDefaultEqParams,
  createDefaultFlangerParams, createDefaultGateParams, createDefaultGranularParams, createDefaultLimiterParams, createDefaultLoFiParams,
  createDefaultPhaserParams, createDefaultReverbParams, createDefaultSamplerParams, createDefaultSaturatorParams, createDefaultSpectralParams,
  createDefaultSpectrumParams, createDefaultSynthParams, createDefaultTremoloParams, createDefaultUtilityParams, mergeSynthParams,
  normalizeEqParams, normalizeGranularParams,
} from '@daw-browser/shared'
import type { DrumRackPadParams, SynthParamsUpdate } from '@daw-browser/shared'

import Arpeggiator from '~/components/effects/Arpeggiator'
import AutoFilter from '~/components/effects/AutoFilter'
import AutoPan from '~/components/effects/AutoPan'
import Chorus from '~/components/effects/Chorus'
import Compressor from '~/components/effects/Compressor'
import Delay from '~/components/effects/Delay'
import DrumRack from '~/components/effects/DrumRack'
import Ensemble from '~/components/effects/Ensemble'
import Eq from '~/components/effects/Eq'
import Flanger from '~/components/effects/Flanger'
import Gate from '~/components/effects/Gate'
import Granular from '~/components/effects/Granular'
import Limiter from '~/components/effects/Limiter'
import LoFi from '~/components/effects/LoFi'
import Phaser from '~/components/effects/Phaser'
import Reverb from '~/components/effects/Reverb'
import Sampler from '~/components/effects/Sampler'
import Saturator from '~/components/effects/Saturator'
import Spectral from '~/components/effects/Spectral'
import Spectrum from '~/components/effects/Spectrum'
import Synth from '~/components/effects/Synth'
import Tremolo from '~/components/effects/Tremolo'
import Utility from '~/components/effects/Utility'

// Local, in-memory parameters for a marketing demo: the real panel runs on defaults, nothing reaches an audio engine,
// and there are no samples or analysis frames, so sample and analysis panels show their idle state.
function createDemo<P extends { enabled: boolean }>(createDefault: () => P) {
  // Boxed so the generic parameter object is never mistaken for a signal updater function.
  const [state, setState] = createSignal({ params: createDefault() })

  return {
    params: () => state().params,
    onChange: (updates: Partial<P>) => setState((previous) => ({ params: { ...previous.params, ...updates } })),
    onToggleEnabled: (enabled: boolean) => setState((previous) => ({ params: { ...previous.params, enabled } })),
    onReset: () => setState({ params: createDefault() }),
  }
}

const noop = () => {}
const noSubscription = () => noop

function UtilityDemo() {
  const demo = createDemo(createDefaultUtilityParams)

  return <Utility {...demo} params={demo.params()} />
}

function EqDemo() {
  const [params, setParams] = createSignal(createDefaultEqParams())

  return (
    <Eq
      params={params()}
      onBandChange={(bandId, updates) => setParams((previous) => ({ ...previous, bands: previous.bands.map((band) => band.id === bandId ? { ...band, ...updates } : band) }))}
      onParamsChange={(updates) => setParams((previous) => normalizeEqParams({ ...previous, ...updates }))}
      onBandToggle={(bandId) => setParams((previous) => ({ ...previous, bands: previous.bands.map((band) => band.id === bandId ? { ...band, enabled: !band.enabled } : band) }))}
      onToggleEnabled={(enabled) => setParams((previous) => ({ ...previous, enabled }))}
      onReset={() => setParams(createDefaultEqParams())}
    />
  )
}

function AutoFilterDemo() {
  const demo = createDemo(createDefaultAutoFilterParams)

  return <AutoFilter {...demo} params={demo.params()} />
}

function GateDemo() {
  const demo = createDemo(createDefaultGateParams)

  return <Gate {...demo} params={demo.params()} tracks={[]} targetId="" effectInstanceId="" onSourceChange={noop} />
}

function CompressorDemo() {
  const demo = createDemo(createDefaultCompressorParams)

  return <Compressor {...demo} params={demo.params()} />
}

function SaturatorDemo() {
  const demo = createDemo(createDefaultSaturatorParams)

  return <Saturator {...demo} params={demo.params()} />
}

function LimiterDemo() {
  const demo = createDemo(createDefaultLimiterParams)

  return <Limiter {...demo} params={demo.params()} targetId="" effectInstanceId="" />
}

function LoFiDemo() {
  const demo = createDemo(createDefaultLoFiParams)

  return <LoFi {...demo} params={demo.params()} />
}

function ChorusDemo() {
  const demo = createDemo(createDefaultChorusParams)

  return <Chorus {...demo} params={demo.params()} />
}

function FlangerDemo() {
  const demo = createDemo(createDefaultFlangerParams)

  return <Flanger {...demo} params={demo.params()} />
}

function PhaserDemo() {
  const demo = createDemo(createDefaultPhaserParams)

  return <Phaser {...demo} params={demo.params()} />
}

function TremoloDemo() {
  const demo = createDemo(createDefaultTremoloParams)

  return <Tremolo {...demo} params={demo.params()} />
}

function AutoPanDemo() {
  const demo = createDemo(createDefaultAutoPanParams)

  return <AutoPan {...demo} params={demo.params()} />
}

function EnsembleDemo() {
  const demo = createDemo(createDefaultEnsembleParams)

  return <Ensemble {...demo} params={demo.params()} />
}

function DelayDemo() {
  const demo = createDemo(createDefaultDelayParams)

  return <Delay {...demo} params={demo.params()} />
}

function ReverbDemo() {
  const demo = createDemo(createDefaultReverbParams)

  return <Reverb {...demo} params={demo.params()} />
}

function SpectralDemo() {
  const demo = createDemo(createDefaultSpectralParams)

  return <Spectral {...demo} params={demo.params()} tracks={[]} targetId="" onSourceChange={noop} />
}

function SpectrumDemo() {
  const demo = createDemo(createDefaultSpectrumParams)

  return <Spectrum {...demo} params={demo.params()} frame={null} />
}

function SynthDemo() {
  const [params, setParams] = createSignal(createDefaultSynthParams())

  return <Synth params={params()} onChange={(updates: SynthParamsUpdate) => setParams((previous) => mergeSynthParams(previous, updates))} onReset={() => setParams(createDefaultSynthParams())} />
}

function SamplerDemo() {
  const [params, setParams] = createSignal(createDefaultSamplerParams())

  return (
    <Sampler
      params={params()}
      canWrite
      buffers={() => undefined}
      subscribeBuffers={noSubscription}
      onAddZone={noop}
      onRemoveZone={noop}
      onRetryZone={noop}
      onReset={() => setParams(createDefaultSamplerParams())}
      onUpdate={(updates) => setParams((previous) => ({ ...previous, ...updates }))}
      onUpdateZone={noop}
      onUpdateMode={noop}
    />
  )
}

function DrumRackDemo() {
  const [params, setParams] = createSignal(createDefaultDrumRackParams())
  const updatePad = (padId: string, updates: Partial<DrumRackPadParams>) => setParams((previous) => ({ ...previous, pads: previous.pads.map((pad) => pad.id === padId ? { ...pad, ...updates } : pad) }))

  return (
    <DrumRack
      params={params()}
      targetId=""
      canWrite
      onPreviewNote={noop}
      onAssignSampleToPad={(padId, sample) => setParams((previous) => assignSampleToDrumRackPad(previous, padId, sample))}
      onReset={() => setParams(createDefaultDrumRackParams())}
      onUpdatePad={updatePad}
      onUpdateInterpolation={(interpolation) => setParams((previous) => ({ ...previous, interpolation }))}
      onRetry={noop}
      subscribeBuffers={noSubscription}
    />
  )
}

function GranularDemo() {
  const [params, setParams] = createSignal(createDefaultGranularParams())

  return (
    <Granular
      params={params()}
      canWrite
      onReset={() => setParams(createDefaultGranularParams())}
      onRetry={noop}
      onUpdate={(updates) => setParams((previous) => normalizeGranularParams({ ...previous, ...updates }))}
    />
  )
}

function ArpeggiatorDemo() {
  const demo = createDemo(createDefaultArpeggiatorParams)

  return <Arpeggiator {...demo} params={demo.params()} />
}

// Mounts the real panel for one device with default parameters.
export default function DevicePlayground(props: { id: string }) {
  return (
    <Switch>
      <Match when={props.id === 'utility'}><UtilityDemo /></Match>
      <Match when={props.id === 'eq'}><EqDemo /></Match>
      <Match when={props.id === 'autofilter'}><AutoFilterDemo /></Match>
      <Match when={props.id === 'gate'}><GateDemo /></Match>
      <Match when={props.id === 'compressor'}><CompressorDemo /></Match>
      <Match when={props.id === 'saturator'}><SaturatorDemo /></Match>
      <Match when={props.id === 'limiter'}><LimiterDemo /></Match>
      <Match when={props.id === 'lofi'}><LoFiDemo /></Match>
      <Match when={props.id === 'chorus'}><ChorusDemo /></Match>
      <Match when={props.id === 'flanger'}><FlangerDemo /></Match>
      <Match when={props.id === 'phaser'}><PhaserDemo /></Match>
      <Match when={props.id === 'tremolo'}><TremoloDemo /></Match>
      <Match when={props.id === 'autopan'}><AutoPanDemo /></Match>
      <Match when={props.id === 'ensemble'}><EnsembleDemo /></Match>
      <Match when={props.id === 'delay'}><DelayDemo /></Match>
      <Match when={props.id === 'reverb'}><ReverbDemo /></Match>
      <Match when={props.id === 'spectral'}><SpectralDemo /></Match>
      <Match when={props.id === 'spectrum'}><SpectrumDemo /></Match>
      <Match when={props.id === 'synth'}><SynthDemo /></Match>
      <Match when={props.id === 'sampler'}><SamplerDemo /></Match>
      <Match when={props.id === 'drum-rack'}><DrumRackDemo /></Match>
      <Match when={props.id === 'granular'}><GranularDemo /></Match>
      <Match when={props.id === 'arpeggiator'}><ArpeggiatorDemo /></Match>
    </Switch>
  )
}
