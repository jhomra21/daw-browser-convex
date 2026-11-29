import { createEffect, createSignal, createUniqueId, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type {
  SynthAutomationParameterId,
  SynthEnvelopeParams,
  SynthFilterCurve,
  SynthLfoWave,
  SynthModulationDestination,
  SynthModulationSource,
  SynthOscillatorParams,
  SynthParams,
  SynthParamsUpdate,
  SynthWave,
} from '@daw-browser/shared'
import { AUTO_FILTER_LFO_DIVISIONS, createDefaultSynthParams, isSynthFilterMode, isSynthVoiceMode, isSynthWave, SYNTH_PARAMETER_LIMITS } from '@daw-browser/shared'
import EffectShell from '~/components/effects/EffectShell'
import {
  createSynthEnvelopePath,
  createSynthFilterResponsePath,
  createSynthWavePath,
} from '~/components/effects/synth-visualizations'
import Knob from '~/components/ui/knob'
import { ChoiceMenu, DeviceToggleButton } from '~/components/ui/device-control'
import { cn } from '~/lib/utils'
import { formatDeviceFrequency, formatDeviceMilliseconds, formatDevicePercent } from '~/lib/device-value-format'

type SynthProps = {
  params: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  onReset?: () => void
  disabled?: boolean
  class?: string
  instanceId?: string
  automationRangesByParameterId?: ReadonlyMap<string, { min: number; max: number }>
  onAutomationParameterTouch?: (parameterId: SynthAutomationParameterId) => void
  onManualAutomationOverride?: (parameterId: SynthAutomationParameterId) => void
}

type AutomationProps = Pick<SynthProps,
  'automationRangesByParameterId' | 'onAutomationParameterTouch' | 'onManualAutomationOverride'
>

type EnvelopeTab = 'amp' | 'filter'

type SourceTab = 'lfo' | 'mod' | 'voice' | 'noise'

const envelopeTabs = ['amp', 'filter'] satisfies readonly EnvelopeTab[]
const sourceTabs = ['lfo', 'mod', 'voice', 'noise'] satisfies readonly SourceTab[]

const LFO_WAVES: { value: SynthLfoWave; label: string }[] = [
  { value: 'sine', label: 'Sine' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'sawUp', label: 'Saw Up' },
  { value: 'sawDown', label: 'Saw Down' },
  { value: 'square', label: 'Square' },
  { value: 'sampleHold', label: 'S&H' },
  { value: 'wander', label: 'Wander' },
]

const LFO_DIVISIONS = AUTO_FILTER_LFO_DIVISIONS.map((label, value) => ({ value, label }))

const MODULATION_SOURCES: { value: SynthModulationSource; label: string }[] = [
  { value: 'env2', label: 'Env 2' },
  { value: 'lfo', label: 'LFO' },
  { value: 'key', label: 'Key' },
  { value: 'velocity', label: 'Velocity' },
  { value: 'modwheel', label: 'Modwheel' },
  { value: 'pressure', label: 'Pressure' },
  { value: 'slide', label: 'Slide' },
]

const MODULATION_DESTINATIONS: { value: SynthModulationDestination; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'osc1Gain', label: 'Osc 1 Gain' },
  { value: 'osc1Shape', label: 'Osc 1 Shape' },
  { value: 'osc2Gain', label: 'Osc 2 Gain' },
  { value: 'osc2Detune', label: 'Osc 2 Detune' },
  { value: 'noiseGain', label: 'Noise Gain' },
  { value: 'lpFrequency', label: 'LP Freq' },
  { value: 'lpResonance', label: 'LP Res' },
  { value: 'hpFrequency', label: 'HP Freq' },
  { value: 'lfoRate', label: 'LFO Rate' },
  { value: 'mainVolume', label: 'Main Volume' },
]

const formatFrequency = (frequencyHz: number) => formatDeviceFrequency(frequencyHz, 1)

const formatSeconds = (seconds: number) => (
  seconds < 1 ? formatDeviceMilliseconds(seconds * 1000, 0) : `${seconds.toFixed(2)} s`
)

const formatPercent = formatDevicePercent
const formatCents = (value: number) => `${value > 0 ? '+' : ''}${Math.round(value)} ct`
const formatOctaves = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)} oct`

function SynthPanel(props: {
  title: string
  children: JSX.Element
  headerActions?: JSX.Element
  class?: string
}) {
  return (
    <section class={cn('flex min-w-0 flex-col bg-app-surface', props.class)}>
      <header class="flex min-h-7 items-center justify-between gap-1 border-b border-border bg-muted/40 px-2">
        <h3 class="truncate text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{props.title}</h3>
        {props.headerActions}
      </header>
      <div class="min-h-0 flex-1 p-2">{props.children}</div>
    </section>
  )
}

function WavePreview(props: { wave: SynthWave; morph: number; color: string }) {
  return (
    <svg class="h-9 w-full" viewBox="0 0 220 36" preserveAspectRatio="none" aria-hidden="true">
      <line class="stroke-border" x1="0" y1="18" x2="220" y2="18" stroke-width="1" />
      <path d={createSynthWavePath(props.wave, 220, 36, props.morph)} stroke={props.color} stroke-width="2" fill="none" />
    </svg>
  )
}

function EnvelopePreview(props: { envelope: SynthEnvelopeParams; color: string }) {
  return (
    <svg class="h-full min-h-0 w-full" viewBox="0 0 220 64" preserveAspectRatio="none" aria-hidden="true">
      <path
        d={createSynthEnvelopePath(props.envelope, 220, 64)}
        stroke={props.color}
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
        fill="none"
      />
    </svg>
  )
}

function FilterPreview(props: { curve: SynthFilterCurve }) {
  return (
    <svg class="h-9 w-full" viewBox="0 0 240 36" preserveAspectRatio="none" aria-hidden="true">
      <line class="stroke-border" x1="6" y1="18" x2="234" y2="18" stroke-width="1" />
      <path d={createSynthFilterResponsePath(props.curve, 240, 36)} stroke="#c084fc" stroke-width="2" fill="none" />
    </svg>
  )
}

function SynthKnob(props: {
  label: string
  visibleLabel?: string
  value: number
  valueLabel: string
  resetValue: number
  min: number
  max: number
  step: number
  parameterId?: SynthAutomationParameterId
  logarithmic?: boolean
  zeroAwareLogarithmic?: boolean
  bipolar?: boolean
  disabled?: boolean
  automationRangesByParameterId?: ReadonlyMap<string, { min: number; max: number }>
  onAutomationParameterTouch?: (parameterId: SynthAutomationParameterId) => void
  onManualAutomationOverride?: (parameterId: SynthAutomationParameterId) => void
  onValueChange: (value: number) => void
}) {
  const automationRange = () => props.parameterId ? props.automationRangesByParameterId?.get(props.parameterId) : undefined

  return (
    <Knob
      label={props.label}
      visibleLabel={props.visibleLabel}
      ariaLabel={props.label}
      value={props.value}
      valueLabel={props.valueLabel}
      resetValue={props.resetValue}
      min={props.min}
      max={props.max}
      step={props.step}
      logarithmic={props.logarithmic}
      zeroAwareLogarithmic={props.zeroAwareLogarithmic}
      bipolar={props.bipolar}
      disabled={props.disabled}
      automationRange={automationRange()}
      automated={Boolean(automationRange())}
      onAutomationSelect={() => {
        if (props.parameterId) props.onAutomationParameterTouch?.(props.parameterId)
      }}
      onValueChange={(value) => {
        if (props.parameterId) props.onManualAutomationOverride?.(props.parameterId)
        props.onValueChange(value)
      }}
    />
  )
}

function NativeSelect(props: {
  ariaLabel: string
  class: string
  disabled?: boolean
  value: string
  onChange: (value: string) => void
  children: JSX.Element
}) {
  let changedByPointer = false

  return (
    <select
      class={cn(
        'transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary dark:focus-visible:ring-cyan-300/70',
        props.class,
      )}
      aria-label={props.ariaLabel}
      disabled={props.disabled}
      value={props.value}
      onPointerDown={() => { changedByPointer = true }}
      onKeyDown={() => { changedByPointer = false }}
      onBlur={() => { changedByPointer = false }}
      onChange={(event) => {
        props.onChange(event.currentTarget.value)

        if (changedByPointer) event.currentTarget.blur()
        changedByPointer = false
      }}
    >
      {props.children}
    </select>
  )
}

function OscillatorPanel(props: {
  index: 0 | 1
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
} & AutomationProps) {
  const oscillator = () => props.params.oscillators[props.index]
  const isFirst = () => props.index === 0

  const update = (updates: Partial<SynthOscillatorParams>) => (
    props.onChange({ oscillators: isFirst() ? [updates] : [undefined, updates] })
  )

  const defaults = () => props.defaults.oscillators[props.index]
  const oscillatorLabel = () => `Oscillator ${props.index + 1}`
  const levelParameterId = (): SynthAutomationParameterId => isFirst() ? 'osc1.level' : 'osc2.level'
  const detuneParameterId = (): SynthAutomationParameterId => isFirst() ? 'osc1.detune' : 'osc2.detune'

  return (
    <SynthPanel
      title={`Osc ${props.index + 1}`}
      headerActions={(
        <div class="flex items-center gap-1">
          <NativeSelect
            class="h-6 max-w-13 border border-border bg-muted px-1 text-2xs text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            ariaLabel={`${oscillatorLabel()} waveform`}
            disabled={props.disabled || !oscillator().enabled}
            value={oscillator().wave}
            onChange={(value) => {
              if (isSynthWave(value)) update({ wave: value })
            }}
          >
            <option value="sine">Sin</option>
            <option value="square">Sq</option>
            <option value="sawtooth">Saw</option>
            <option value="triangle">Tri</option>
          </NativeSelect>
          <button type="button" class={cn(toggleClass(oscillator().enabled), 'w-9 shrink-0')} disabled={props.disabled} aria-pressed={oscillator().enabled ? "true" : "false"} aria-label={`${oscillatorLabel()} enabled`} onClick={() => update({ enabled: !oscillator().enabled })}>{oscillator().enabled ? 'On' : 'Off'}</button>
        </div>
      )}
    >
      <div class="flex h-full flex-col gap-1.5">
        <div class={cn('border-y border-border/60 bg-background/40', !oscillator().enabled && 'opacity-50')}><WavePreview wave={oscillator().wave} morph={oscillator().morph} color={isFirst() ? '#67e8f9' : '#86efac'} /></div>
        <div class="grid grid-cols-5 gap-1 justify-items-center">
          <SynthKnob label="Level" value={oscillator().level} valueLabel={formatPercent(oscillator().level)} resetValue={defaults().level} {...SYNTH_PARAMETER_LIMITS.oscillatorLevel} step={0.01} parameterId={levelParameterId()} disabled={props.disabled || !oscillator().enabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(level) => update({ level })} />
          <SynthKnob label="Shape" value={oscillator().morph} valueLabel={formatPercent(oscillator().morph)} resetValue={defaults().morph} {...SYNTH_PARAMETER_LIMITS.oscillatorMorph} step={0.01} disabled={props.disabled || !oscillator().enabled || oscillator().wave === 'sine'} onValueChange={(morph) => update({ morph })} />
          <SynthKnob label="Octave" visibleLabel="Oct" value={oscillator().octave} valueLabel={`${oscillator().octave > 0 ? '+' : ''}${oscillator().octave} oct`} resetValue={defaults().octave} {...SYNTH_PARAMETER_LIMITS.oscillatorOctave} step={1} bipolar disabled={props.disabled || !oscillator().enabled} onValueChange={(octave) => update({ octave })} />
          <SynthKnob label="Semitone" visibleLabel="Semi" value={oscillator().semitone} valueLabel={`${oscillator().semitone > 0 ? '+' : ''}${oscillator().semitone} st`} resetValue={defaults().semitone} {...SYNTH_PARAMETER_LIMITS.oscillatorSemitone} step={1} bipolar disabled={props.disabled || !oscillator().enabled} onValueChange={(semitone) => update({ semitone })} />
          <SynthKnob label="Detune" value={oscillator().detuneCents} valueLabel={formatCents(oscillator().detuneCents)} resetValue={defaults().detuneCents} {...SYNTH_PARAMETER_LIMITS.oscillatorDetuneCents} step={1} bipolar parameterId={detuneParameterId()} disabled={props.disabled || !oscillator().enabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(detuneCents) => update({ detuneCents })} />
        </div>
      </div>
    </SynthPanel>
  )
}

function FilterPanel(props: {
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
} & AutomationProps) {
  const filterDisabled = () => props.disabled || !props.params.filter.enabled

  return (
    <SynthPanel
      title="Filter"
      headerActions={(
        <div class="flex items-center gap-1">
          <NativeSelect
            class="h-6 max-w-15 border border-border bg-muted px-1 text-2xs text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            ariaLabel="Filter slope"
            disabled={props.disabled}
            value={String(props.params.filter.slope)}
            onChange={(value) => props.onChange({ filter: { slope: value === '24' ? 24 : 12 } })}
          >
            <option value="12">12 dB</option>
            <option value="24">24 dB</option>
          </NativeSelect>
          <NativeSelect
            class="h-6 max-w-15 border border-border bg-muted px-1 text-2xs text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            ariaLabel="Filter mode"
            disabled={props.disabled}
            value={props.params.filter.mode}
            onChange={(value) => {
              if (isSynthFilterMode(value)) props.onChange({ filter: { mode: value } })
            }}
          >
            <option value="lowpass">Low</option>
            <option value="highpass">High</option>
            <option value="bandpass">Band</option>
            <option value="notch">Notch</option>
          </NativeSelect>
          <button type="button" class={cn(toggleClass(props.params.filter.enabled), 'w-9 shrink-0')} disabled={props.disabled} aria-pressed={props.params.filter.enabled ? "true" : "false"} aria-label="Filter enabled" onClick={() => props.onChange({ filter: { enabled: !props.params.filter.enabled } })}>{props.params.filter.enabled ? 'On' : 'Off'}</button>
        </div>
      )}
    >
      <div class="flex h-full flex-col gap-1.5">
        <div class={cn('border-y border-border/60 bg-background/40', !props.params.filter.enabled && 'opacity-50')}><FilterPreview curve={{ mode: props.params.filter.mode, slope: props.params.filter.slope, frequencyHz: props.params.filter.frequencyHz, resonance: props.params.filter.resonance, highpassHz: props.params.filter.highpassHz }} /></div>
        <div class="grid grid-cols-5 gap-1 justify-items-center">
          <SynthKnob label="Cutoff" value={props.params.filter.frequencyHz} valueLabel={formatFrequency(props.params.filter.frequencyHz)} resetValue={props.defaults.filter.frequencyHz} {...SYNTH_PARAMETER_LIMITS.filterFrequencyHz} step={1} logarithmic parameterId="filter.frequency" disabled={filterDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(frequencyHz) => props.onChange({ filter: { frequencyHz } })} />
          <SynthKnob label="Resonance" visibleLabel="Res" value={props.params.filter.resonance} valueLabel={formatPercent(props.params.filter.resonance)} resetValue={props.defaults.filter.resonance} {...SYNTH_PARAMETER_LIMITS.filterResonance} step={0.01} parameterId="filter.q" disabled={filterDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(resonance) => props.onChange({ filter: { resonance } })} />
          <SynthKnob label="High-pass frequency" visibleLabel="HP" value={props.params.filter.highpassHz} valueLabel={props.params.filter.highpassHz <= SYNTH_PARAMETER_LIMITS.filterHighpassHz.min ? 'Off' : formatFrequency(props.params.filter.highpassHz)} resetValue={props.defaults.filter.highpassHz} {...SYNTH_PARAMETER_LIMITS.filterHighpassHz} step={1} logarithmic disabled={filterDisabled()} onValueChange={(highpassHz) => props.onChange({ filter: { highpassHz } })} />
          <SynthKnob label="Key tracking" visibleLabel="Key" value={props.params.filter.keyTracking} valueLabel={formatPercent(props.params.filter.keyTracking)} resetValue={props.defaults.filter.keyTracking} {...SYNTH_PARAMETER_LIMITS.filterKeyTracking} step={0.01} disabled={filterDisabled()} onValueChange={(keyTracking) => props.onChange({ filter: { keyTracking } })} />
          <SynthKnob label="Envelope amount" visibleLabel="Env" value={props.params.filter.envelopeAmountOctaves} valueLabel={formatOctaves(props.params.filter.envelopeAmountOctaves)} resetValue={props.defaults.filter.envelopeAmountOctaves} {...SYNTH_PARAMETER_LIMITS.filterEnvelopeAmountOctaves} step={0.01} bipolar parameterId="filter.envAmount" disabled={filterDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(envelopeAmountOctaves) => props.onChange({ filter: { envelopeAmountOctaves } })} />
        </div>
      </div>
    </SynthPanel>
  )
}

function EnvelopeDrawer(props: {
  envelope: SynthEnvelopeParams
  defaults: SynthEnvelopeParams
  disabled?: boolean
  previewColor: string
  parameterPrefix: 'amp' | 'filter'
  onChange: (updates: Partial<SynthEnvelopeParams>) => void
} & AutomationProps) {
  const parameterId = (field: 'attack' | 'decay' | 'sustain' | 'release'): SynthAutomationParameterId => `${props.parameterPrefix}.${field}`

  return (
    <div class="grid h-28 grid-cols-[minmax(8rem,1fr)_auto] gap-2 px-2 py-1.5">
      <div class="h-full min-h-0 min-w-0 border-y border-border/60 bg-background/40"><EnvelopePreview envelope={props.envelope} color={props.previewColor} /></div>
      <div class="grid grid-cols-4 gap-1 justify-items-center">
        <SynthKnob label="Attack" visibleLabel="A" value={props.envelope.attackSec} valueLabel={formatSeconds(props.envelope.attackSec)} resetValue={props.defaults.attackSec} {...SYNTH_PARAMETER_LIMITS.envelopeSeconds} step={0.001} logarithmic zeroAwareLogarithmic parameterId={parameterId('attack')} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(attackSec) => props.onChange({ attackSec })} />
        <SynthKnob label="Decay" visibleLabel="D" value={props.envelope.decaySec} valueLabel={formatSeconds(props.envelope.decaySec)} resetValue={props.defaults.decaySec} {...SYNTH_PARAMETER_LIMITS.envelopeSeconds} step={0.001} logarithmic zeroAwareLogarithmic parameterId={parameterId('decay')} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(decaySec) => props.onChange({ decaySec })} />
        <SynthKnob label="Sustain" visibleLabel="S" value={props.envelope.sustain} valueLabel={formatPercent(props.envelope.sustain)} resetValue={props.defaults.sustain} {...SYNTH_PARAMETER_LIMITS.sustain} step={0.01} parameterId={parameterId('sustain')} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(sustain) => props.onChange({ sustain })} />
        <SynthKnob label="Release" visibleLabel="R" value={props.envelope.releaseSec} valueLabel={formatSeconds(props.envelope.releaseSec)} resetValue={props.defaults.releaseSec} {...SYNTH_PARAMETER_LIMITS.envelopeSeconds} step={0.001} logarithmic zeroAwareLogarithmic parameterId={parameterId('release')} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(releaseSec) => props.onChange({ releaseSec })} />
      </div>
    </div>
  )
}

function LfoDrawer(props: {
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
} & AutomationProps) {
  const lfoDisabled = () => props.disabled || !props.params.lfo.enabled

  return (
    <div class="flex h-28 min-w-0 items-center gap-2 overflow-x-auto px-2 py-1.5">
      <div class="flex shrink-0 items-center gap-1">
        <div class="w-20"><ChoiceMenu label="LFO waveform" choices={LFO_WAVES} value={props.params.lfo.wave} disabled={lfoDisabled()} onSelect={(wave) => props.onChange({ lfo: { wave } })} /></div>
        <DeviceToggleButton label="Sync" ariaLabel="Sync the LFO rate to the tempo" active={props.params.lfo.sync} disabled={lfoDisabled()} onClick={() => props.onChange({ lfo: { sync: !props.params.lfo.sync } })} />
        <DeviceToggleButton label="R" ariaLabel="Retrigger the LFO on every note" active={props.params.lfo.retrigger} disabled={lfoDisabled()} onClick={() => props.onChange({ lfo: { retrigger: !props.params.lfo.retrigger } })} />
        <button type="button" class={cn(toggleClass(props.params.lfo.enabled), 'w-9 shrink-0')} disabled={props.disabled} aria-pressed={props.params.lfo.enabled ? "true" : "false"} aria-label="LFO enabled" onClick={() => props.onChange({ lfo: { enabled: !props.params.lfo.enabled } })}>{props.params.lfo.enabled ? 'On' : 'Off'}</button>
      </div>
      <div class="grid min-w-max flex-1 grid-cols-5 gap-1 justify-items-center">
        <Show
          when={props.params.lfo.sync}
          fallback={<SynthKnob label="Rate" value={props.params.lfo.frequencyHz} valueLabel={formatFrequency(props.params.lfo.frequencyHz)} resetValue={props.defaults.lfo.frequencyHz} {...SYNTH_PARAMETER_LIMITS.lfoFrequencyHz} step={0.01} logarithmic parameterId="lfo.rate" disabled={lfoDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(frequencyHz) => props.onChange({ lfo: { frequencyHz } })} />}
        >
          <div class="grid w-14 gap-1 text-center text-2xs text-muted-foreground">
            <ChoiceMenu label="LFO rate division" choices={LFO_DIVISIONS} value={props.params.lfo.division} disabled={lfoDisabled()} onSelect={(division) => props.onChange({ lfo: { division } })} />
            Rate
          </div>
        </Show>
        <SynthKnob label="Pitch" value={props.params.lfo.pitchCents} valueLabel={formatCents(props.params.lfo.pitchCents)} resetValue={props.defaults.lfo.pitchCents} {...SYNTH_PARAMETER_LIMITS.lfoPitchCents} step={1} bipolar parameterId="lfo.pitchDepth" disabled={lfoDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(pitchCents) => props.onChange({ lfo: { pitchCents } })} />
        <SynthKnob label="Filter depth" visibleLabel="Filter" value={props.params.lfo.filterOctaves} valueLabel={formatOctaves(props.params.lfo.filterOctaves)} resetValue={props.defaults.lfo.filterOctaves} {...SYNTH_PARAMETER_LIMITS.lfoFilterOctaves} step={0.01} bipolar parameterId="lfo.filterDepth" disabled={lfoDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(filterOctaves) => props.onChange({ lfo: { filterOctaves } })} />
        <SynthKnob label="Amp depth" visibleLabel="Amp" value={props.params.lfo.amp} valueLabel={formatPercent(props.params.lfo.amp)} resetValue={props.defaults.lfo.amp} {...SYNTH_PARAMETER_LIMITS.lfoAmp} step={0.01} parameterId="lfo.ampDepth" disabled={lfoDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(amp) => props.onChange({ lfo: { amp } })} />
        <SynthKnob label="Pan depth" visibleLabel="Pan" value={props.params.lfo.pan} valueLabel={formatPercent(props.params.lfo.pan)} resetValue={props.defaults.lfo.pan} {...SYNTH_PARAMETER_LIMITS.lfoPan} step={0.01} parameterId="lfo.panDepth" disabled={lfoDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(pan) => props.onChange({ lfo: { pan } })} />
      </div>
    </div>
  )
}

function ModulationSlotRow(props: {
  index: 0 | 1 | 2
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
}) {
  const slot = () => props.params.modulation[props.index]

  const update = (change: Partial<SynthParams['modulation'][0]>) => (
    props.onChange({ modulation: props.index === 0 ? [change] : props.index === 1 ? [undefined, change] : [undefined, undefined, change] })
  )

  return (
    <div class="grid grid-cols-[4.5rem_6.5rem_minmax(0,1fr)_3rem] items-center gap-1">
      <ChoiceMenu label={`Modulation ${props.index + 1} source`} choices={MODULATION_SOURCES} value={slot().source} disabled={props.disabled === true} onSelect={(source) => update({ source })} />
      <ChoiceMenu label={`Modulation ${props.index + 1} destination`} choices={MODULATION_DESTINATIONS} value={slot().destination} disabled={props.disabled === true} onSelect={(destination) => update({ destination })} />
      <input type="range" class="min-w-0" aria-label={`Modulation ${props.index + 1} amount`} min={-100} max={100} step={1} value={Math.round(slot().amount * 100)} disabled={props.disabled || slot().destination === 'none'} onInput={(event) => update({ amount: Number(event.currentTarget.value) / 100 })} onDblClick={() => update({ amount: props.defaults.modulation[props.index].amount })} />
      <span class="text-right text-2xs tabular-nums text-muted-foreground">{Math.round(slot().amount * 100)}%</span>
    </div>
  )
}

function ModulationDrawer(props: {
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
}) {
  return (
    <div class="flex h-28 min-w-0 flex-col justify-center gap-1 px-2 py-1.5">
      <ModulationSlotRow index={0} {...props} />
      <ModulationSlotRow index={1} {...props} />
      <ModulationSlotRow index={2} {...props} />
      <div class="grid grid-cols-[4.5rem_6.5rem_minmax(0,1fr)_3rem] items-center gap-1 border-t border-border/60 pt-1">
        <span class="col-span-2 text-2xs text-muted-foreground">Vel &gt; Vol</span>
        <input type="range" class="min-w-0" aria-label="Velocity to volume" min={0} max={100} step={1} value={Math.round(props.params.velocityToVolume * 100)} disabled={props.disabled} onInput={(event) => props.onChange({ velocityToVolume: Number(event.currentTarget.value) / 100 })} onDblClick={() => props.onChange({ velocityToVolume: props.defaults.velocityToVolume })} />
        <span class="text-right text-2xs tabular-nums text-muted-foreground">{Math.round(props.params.velocityToVolume * 100)}%</span>
      </div>
    </div>
  )
}

function VoiceDrawer(props: {
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
} & AutomationProps) {
  const mode = () => props.params.voiceMode

  return (
    <div class="flex h-28 items-center gap-2 px-2 py-1.5">
      <div class="flex shrink-0 flex-col gap-1">
        <NativeSelect
          class="h-6 w-16 border border-border bg-muted px-1 text-2xs text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          ariaLabel="Voice mode"
          disabled={props.disabled}
          value={mode()}
          onChange={(value) => {
            if (isSynthVoiceMode(value)) props.onChange({ voiceMode: value })
          }}
        >
          <option value="poly">Poly</option>
          <option value="mono">Mono</option>
          <option value="stereo">Stereo</option>
          <option value="unison">Unison</option>
        </NativeSelect>
        <Show when={mode() === 'mono'}>
          <button type="button" class={toggleClass(props.params.legato)} disabled={props.disabled} aria-pressed={props.params.legato ? "true" : "false"} aria-label="Legato" onClick={() => props.onChange({ legato: !props.params.legato })}>Legato {props.params.legato ? 'On' : 'Off'}</button>
        </Show>
      </div>
      <div class="grid flex-1 grid-cols-8 gap-1 justify-items-center">
        <SynthKnob label="Transpose" visibleLabel="Transp" value={props.params.transpose} valueLabel={`${props.params.transpose > 0 ? '+' : ''}${props.params.transpose} st`} resetValue={props.defaults.transpose} {...SYNTH_PARAMETER_LIMITS.transpose} step={1} bipolar disabled={props.disabled} onValueChange={(transpose) => props.onChange({ transpose })} />
        <SynthKnob label="Voices" value={props.params.polyphony} valueLabel={String(props.params.polyphony)} resetValue={props.defaults.polyphony} {...SYNTH_PARAMETER_LIMITS.polyphony} step={1} disabled={props.disabled} onValueChange={(polyphony) => props.onChange({ polyphony })} />
        <Show when={mode() === 'mono'}>
          <SynthKnob label="Thickness" visibleLabel="Thick" value={props.params.thickness} valueLabel={formatPercent(props.params.thickness)} resetValue={props.defaults.thickness} {...SYNTH_PARAMETER_LIMITS.unit} step={0.01} disabled={props.disabled} onValueChange={(thickness) => props.onChange({ thickness })} />
          <SynthKnob label="Glide" value={props.params.glideMs} valueLabel={formatSeconds(props.params.glideMs / 1000)} resetValue={props.defaults.glideMs} {...SYNTH_PARAMETER_LIMITS.glideMs} step={1} zeroAwareLogarithmic disabled={props.disabled || !props.params.legato} onValueChange={(glideMs) => props.onChange({ glideMs })} />
        </Show>
        <Show when={mode() === 'stereo'}>
          <SynthKnob label="Spread" value={props.params.spread} valueLabel={formatPercent(props.params.spread)} resetValue={props.defaults.spread} {...SYNTH_PARAMETER_LIMITS.unit} step={0.01} disabled={props.disabled} onValueChange={(spread) => props.onChange({ spread })} />
        </Show>
        <Show when={mode() === 'unison'}>
          <SynthKnob label="Strength" value={props.params.strength} valueLabel={formatPercent(props.params.strength)} resetValue={props.defaults.strength} {...SYNTH_PARAMETER_LIMITS.unit} step={0.01} disabled={props.disabled} onValueChange={(strength) => props.onChange({ strength })} />
        </Show>
        <SynthKnob label="PB Range" visibleLabel="PB" value={props.params.pitchBendRange} valueLabel={`${props.params.pitchBendRange} st`} resetValue={props.defaults.pitchBendRange} {...SYNTH_PARAMETER_LIMITS.pitchBendRange} step={1} disabled={props.disabled} onValueChange={(pitchBendRange) => props.onChange({ pitchBendRange })} />
        <SynthKnob label="Drift" value={props.params.drift} valueLabel={formatPercent(props.params.drift)} resetValue={props.defaults.drift} {...SYNTH_PARAMETER_LIMITS.unit} step={0.01} disabled={props.disabled} onValueChange={(drift) => props.onChange({ drift })} />
        <SynthKnob label="Gain" value={props.params.gain} valueLabel={formatPercent(props.params.gain)} resetValue={props.defaults.gain} {...SYNTH_PARAMETER_LIMITS.gain} step={0.01} parameterId="output.gain" disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(gain) => props.onChange({ gain })} />
        <SynthKnob label="Pan" value={props.params.pan} valueLabel={formatPercent((props.params.pan + 1) / 2)} resetValue={props.defaults.pan} {...SYNTH_PARAMETER_LIMITS.pan} step={0.01} bipolar parameterId="output.pan" disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(pan) => props.onChange({ pan })} />
      </div>
      <div class="flex shrink-0 flex-col gap-1">
        <button type="button" class={cn(toggleClass(props.params.retrigger), 'min-w-16')} disabled={props.disabled} aria-pressed={props.params.retrigger ? "true" : "false"} aria-label="Retrigger voices" onClick={() => props.onChange({ retrigger: !props.params.retrigger })}>Retrig {props.params.retrigger ? 'On' : 'Off'}</button>
        <button type="button" class={cn(toggleClass(props.params.notePitchBend), 'min-w-16')} disabled={props.disabled} aria-pressed={props.params.notePitchBend ? "true" : "false"} aria-label="Note pitch bend" title="Per-note pitch bend from MPE controllers and clips" onClick={() => props.onChange({ notePitchBend: !props.params.notePitchBend })}>Note PB {props.params.notePitchBend ? 'On' : 'Off'}</button>
        <button type="button" class={cn(toggleClass(props.params.hiQuality), 'min-w-16')} disabled={props.disabled} aria-pressed={props.params.hiQuality ? "true" : "false"} aria-label="Hi-Quality oscillators" title="Renders the oscillators at twice the sample rate" onClick={() => props.onChange({ hiQuality: !props.params.hiQuality })}>HQ {props.params.hiQuality ? 'On' : 'Off'}</button>
      </div>
    </div>
  )
}

function NoiseDrawer(props: {
  params: SynthParams
  defaults: SynthParams
  onChange: (updates: SynthParamsUpdate) => void
  disabled?: boolean
} & AutomationProps) {
  const noiseDisabled = () => props.disabled || !props.params.noise.enabled

  return (
    <div class="flex h-28 items-center gap-3 px-2 py-1.5">
      <svg class={cn('h-12 min-w-0 flex-1 border-y border-border/60 bg-background/40', noiseDisabled() && 'opacity-50')} viewBox="0 0 220 48" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 26 L8 12 L16 33 L24 17 L32 39 L40 9 L48 29 L56 14 L64 36 L72 20 L80 41 L88 8 L96 31 L104 15 L112 38 L120 10 L128 28 L136 18 L144 40 L152 12 L160 34 L168 16 L176 37 L184 11 L192 30 L200 14 L208 35 L220 19" fill="none" stroke="#f8fafc" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      </svg>
      <button type="button" class={cn(toggleClass(props.params.noise.enabled), 'w-9 shrink-0')} disabled={props.disabled} aria-pressed={props.params.noise.enabled ? "true" : "false"} aria-label="Noise enabled" onClick={() => props.onChange({ noise: { enabled: !props.params.noise.enabled } })}>{props.params.noise.enabled ? 'On' : 'Off'}</button>
      <SynthKnob label="Level" value={props.params.noise.level} valueLabel={formatPercent(props.params.noise.level)} resetValue={props.defaults.noise.level} {...SYNTH_PARAMETER_LIMITS.noiseLevel} step={0.01} parameterId="noise.level" disabled={noiseDisabled()} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} onValueChange={(level) => props.onChange({ noise: { level } })} />
    </div>
  )
}

export default function Synth(props: SynthProps) {
  const defaults = createDefaultSynthParams()
  const [envelopeTab, setEnvelopeTab] = createSignal<EnvelopeTab>('amp')
  const [sourceTab, setSourceTab] = createSignal<SourceTab>('lfo')
  const [lastFilterEnvelopeAmount, setLastFilterEnvelopeAmount] = createSignal(1)
  const id = createUniqueId()
  createEffect(
    () => props.instanceId,
    () => {
      setLastFilterEnvelopeAmount(1)
    },
  )
  createEffect(
    () => props.params.filter.envelopeAmountOctaves,
    (amount) => {
      if (amount !== 0) setLastFilterEnvelopeAmount(amount)
    },
  )

  const tabClass = (selected: boolean) => cn(
    'min-h-7 select-none border-r border-border px-2 py-1 text-2xs font-semibold uppercase tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary dark:focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-50',
    selected ? 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-200' : 'text-muted-foreground hover:bg-secondary',
  )

  const filterEnvelopeDisabled = () => props.disabled || !props.params.filter.enabled || props.params.filter.envelopeAmountOctaves === 0

  const updateFilterEnvelopeAmount = (envelopeAmountOctaves: number) => {
    if (envelopeAmountOctaves !== 0) setLastFilterEnvelopeAmount(envelopeAmountOctaves)
    props.onChange({ filter: { envelopeAmountOctaves } })
  }

  return (
    <EffectShell title="Synth" typeLabel="Instrument" onReset={props.onReset} disabled={props.disabled} class={cn('min-w-[59rem] max-w-[62rem]', props.class)}>
      <div class="flex min-h-0 flex-1 flex-col">
        <div class="grid min-h-0 grid-cols-3 divide-x divide-border">
          <OscillatorPanel index={0} params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} />
          <OscillatorPanel index={1} params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} />
          <FilterPanel params={props.params} defaults={defaults} onChange={(updates) => {
            if (updates.filter?.envelopeAmountOctaves !== undefined && updates.filter.envelopeAmountOctaves !== 0) {
              setLastFilterEnvelopeAmount(updates.filter.envelopeAmountOctaves)
            }

            props.onChange(updates)
          }} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} />
        </div>
        <div class="grid grid-cols-[22.5rem_minmax(0,1fr)] divide-x divide-border border-t border-border">
          <section class="min-w-0">
            <div class="flex min-h-7 border-b border-border" role="tablist" aria-label="Synth envelopes">
              <button id={`${id}-amp-env-tab`} type="button" role="tab" class={tabClass(envelopeTab() === 'amp')} aria-selected={envelopeTab() === 'amp' ? "true" : "false"} aria-controls={`${id}-amp-env-panel`} tabindex={envelopeTab() === 'amp' ? 0 : -1} onClick={() => setEnvelopeTab('amp')} onKeyDown={(event) => handleRovingTabKey(event, envelopeTabs, envelopeTab(), setEnvelopeTab)}>Amp Env</button>
              <button id={`${id}-filter-env-tab`} type="button" role="tab" class={tabClass(envelopeTab() === 'filter')} aria-selected={envelopeTab() === 'filter' ? "true" : "false"} aria-controls={`${id}-filter-env-panel`} tabindex={envelopeTab() === 'filter' ? 0 : -1} onClick={() => setEnvelopeTab('filter')} onKeyDown={(event) => handleRovingTabKey(event, envelopeTabs, envelopeTab(), setEnvelopeTab)}>Filter Env</button>
              <Show when={envelopeTab() === 'filter'}>
                <button type="button" class={cn(toggleClass(props.params.filter.envelopeAmountOctaves !== 0), 'ml-auto mr-1 my-0.5 w-9 shrink-0')} disabled={props.disabled} aria-pressed={props.params.filter.envelopeAmountOctaves !== 0 ? "true" : "false"} aria-label="Filter envelope enabled" onClick={() => {
                  if (props.params.filter.envelopeAmountOctaves === 0) {
                    updateFilterEnvelopeAmount(lastFilterEnvelopeAmount())
                  } else {
                    setLastFilterEnvelopeAmount(props.params.filter.envelopeAmountOctaves)
                    updateFilterEnvelopeAmount(0)
                  }
                }}>{props.params.filter.envelopeAmountOctaves === 0 ? 'Off' : 'On'}</button>
              </Show>
            </div>
            <Show when={envelopeTab() === 'amp'}>
              <div id={`${id}-amp-env-panel`} role="tabpanel" aria-labelledby={`${id}-amp-env-tab`}><EnvelopeDrawer envelope={props.params.ampEnvelope} defaults={defaults.ampEnvelope} disabled={props.disabled} previewColor="#a3e635" parameterPrefix="amp" onChange={(ampEnvelope) => props.onChange({ ampEnvelope })} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} /></div>
            </Show>
            <Show when={envelopeTab() === 'filter'}>
              <div id={`${id}-filter-env-panel`} role="tabpanel" aria-labelledby={`${id}-filter-env-tab`}><EnvelopeDrawer envelope={props.params.filter.envelope} defaults={defaults.filter.envelope} disabled={filterEnvelopeDisabled()} previewColor="#c084fc" parameterPrefix="filter" onChange={(envelope) => props.onChange({ filter: { envelope } })} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} /></div>
            </Show>
          </section>
          <section class="min-w-0">
            <div class="flex min-h-7 border-b border-border" role="tablist" aria-label="Synth modulation and sources">
              <button id={`${id}-lfo-tab`} type="button" role="tab" class={tabClass(sourceTab() === 'lfo')} aria-selected={sourceTab() === 'lfo' ? "true" : "false"} aria-controls={`${id}-lfo-panel`} tabindex={sourceTab() === 'lfo' ? 0 : -1} onClick={() => setSourceTab('lfo')} onKeyDown={(event) => handleRovingTabKey(event, sourceTabs, sourceTab(), setSourceTab)}>LFO</button>
              <button id={`${id}-mod-tab`} type="button" role="tab" class={tabClass(sourceTab() === 'mod')} aria-selected={sourceTab() === 'mod' ? "true" : "false"} aria-controls={`${id}-mod-panel`} tabindex={sourceTab() === 'mod' ? 0 : -1} onClick={() => setSourceTab('mod')} onKeyDown={(event) => handleRovingTabKey(event, sourceTabs, sourceTab(), setSourceTab)}>Mod</button>
              <button id={`${id}-voice-out-tab`} type="button" role="tab" class={tabClass(sourceTab() === 'voice')} aria-selected={sourceTab() === 'voice' ? "true" : "false"} aria-controls={`${id}-voice-out-panel`} tabindex={sourceTab() === 'voice' ? 0 : -1} onClick={() => setSourceTab('voice')} onKeyDown={(event) => handleRovingTabKey(event, sourceTabs, sourceTab(), setSourceTab)}>Voice / Out</button>
              <button id={`${id}-noise-tab`} type="button" role="tab" class={tabClass(sourceTab() === 'noise')} aria-selected={sourceTab() === 'noise' ? "true" : "false"} aria-controls={`${id}-noise-panel`} tabindex={sourceTab() === 'noise' ? 0 : -1} onClick={() => setSourceTab('noise')} onKeyDown={(event) => handleRovingTabKey(event, sourceTabs, sourceTab(), setSourceTab)}>Noise</button>
            </div>
            <Show when={sourceTab() === 'lfo'}><div id={`${id}-lfo-panel`} role="tabpanel" aria-labelledby={`${id}-lfo-tab`}><LfoDrawer params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} /></div></Show>
            <Show when={sourceTab() === 'mod'}><div id={`${id}-mod-panel`} role="tabpanel" aria-labelledby={`${id}-mod-tab`}><ModulationDrawer params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} /></div></Show>
            <Show when={sourceTab() === 'voice'}><div id={`${id}-voice-out-panel`} role="tabpanel" aria-labelledby={`${id}-voice-out-tab`}><VoiceDrawer params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} /></div></Show>
            <Show when={sourceTab() === 'noise'}><div id={`${id}-noise-panel`} role="tabpanel" aria-labelledby={`${id}-noise-tab`}><NoiseDrawer params={props.params} defaults={defaults} onChange={props.onChange} disabled={props.disabled} automationRangesByParameterId={props.automationRangesByParameterId} onAutomationParameterTouch={props.onAutomationParameterTouch} onManualAutomationOverride={props.onManualAutomationOverride} /></div></Show>
          </section>
        </div>
      </div>
    </EffectShell>
  )
}

function toggleClass(enabled: boolean): string {
  return cn(
    'min-h-6 select-none border border-border px-1.5 text-2xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary dark:focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-50',
    enabled ? 'bg-cyan-500/20 text-cyan-800 dark:text-cyan-200' : 'bg-muted text-foreground/70 dark:text-muted-foreground',
  )
}

function handleRovingTabKey<T extends string>(
  event: KeyboardEvent & { currentTarget: HTMLButtonElement },
  tabs: readonly T[],
  selectedTab: T,
  onSelect: (tab: T) => void,
) {
  const selectedIndex = tabs.indexOf(selectedTab)

  const nextIndex = event.key === 'ArrowLeft'
    ? (selectedIndex + tabs.length - 1) % tabs.length
    : event.key === 'ArrowRight'
      ? (selectedIndex + 1) % tabs.length
      : event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : undefined

  if (nextIndex === undefined) return
  event.preventDefault()
  onSelect(tabs[nextIndex])
  event.currentTarget.parentElement
    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]
    ?.focus()
}
