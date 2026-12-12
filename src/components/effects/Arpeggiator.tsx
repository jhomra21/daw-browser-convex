import { For, Show } from 'solid-js'
import EffectShell from '~/components/effects/EffectShell'
import Knob from '~/components/ui/knob'
import type { ArpeggiatorParams } from '@daw-browser/shared'
import { ARPEGGIATOR_PATTERNS, ARPEGGIATOR_RATES, normalizeArpeggiatorParams } from '@daw-browser/shared'
import { cn } from '~/lib/utils'
import { formatDevicePercent } from '~/lib/device-value-format'

type ArpeggiatorProps = {
  params: ArpeggiatorParams
  onChange: (updates: Partial<ArpeggiatorParams>) => void
  onToggleEnabled?: (enabled: boolean) => void
  onReset?: () => void
  disabled?: boolean
  class?: string
}

const patternNames: Record<ArpeggiatorParams['pattern'], string> = {
  up: 'Up', down: 'Down', updown: 'UpDown', downup: 'DownUp', 'up-and-down': 'Up & Down',
  'down-and-up': 'Down & Up', converge: 'Converge', diverge: 'Diverge',
  'con-and-diverge': 'Con & Diverge', 'pinky-up': 'Pinky Up', 'pinky-updown': 'Pinky UpDown',
  'thumb-up': 'Thumb Up', 'thumb-updown': 'Thumb UpDown', 'play-order': 'Play Order',
  'chord-trigger': 'Chord Trigger', random: 'Random', 'random-other': 'Random Other', 'random-once': 'Random Once',
}

const rates = ARPEGGIATOR_RATES.map((rate) => ({ value: rate, label: rate.endsWith('d') ? `${rate.slice(0, -1)} dotted` : rate.endsWith('t') ? `${rate.slice(0, -1)} triplet` : rate }))

export default function Arpeggiator(props: ArpeggiatorProps) {
  const current = () => normalizeArpeggiatorParams(props.params)
  const patternIndex = () => ARPEGGIATOR_PATTERNS.indexOf(current().pattern)

  const changePattern = (step: number) => {
    const next = (patternIndex() + step + ARPEGGIATOR_PATTERNS.length) % ARPEGGIATOR_PATTERNS.length
    const pattern = ARPEGGIATOR_PATTERNS[next]

    if (pattern) props.onChange({ pattern })
  }

  const disabled = () => props.disabled || !props.params.enabled

  return (
    <EffectShell title="Arpeggiator" typeLabel="MIDI" enabled={props.params.enabled} onToggleEnabled={props.onToggleEnabled} onReset={props.onReset} disabled={props.disabled} class={cn('w-max', props.class)}>
      <div class="flex h-full divide-x divide-border/50">
      <div class="flex w-56 shrink-0 flex-col justify-between px-2 py-2">
      <div class="grid grid-cols-[auto_1fr_auto] items-center gap-2">
        <button class="rounded border border-border px-2 py-1 text-xs" aria-label="Previous style" onClick={() => changePattern(-1)} disabled={disabled()}>‹</button>
        <select class="min-w-0 rounded border border-border bg-muted px-2 py-1 text-xs" aria-label="Arpeggiator style" value={current().pattern} onChange={(event) => {
          const pattern = ARPEGGIATOR_PATTERNS.find((item) => item === event.currentTarget.value)

          if (pattern) props.onChange({ pattern })
        }} disabled={disabled()}>
          <For each={ARPEGGIATOR_PATTERNS}>{(pattern) => <option value={pattern}>{patternNames[pattern]}</option>}</For>
        </select>
        <button class="rounded border border-border px-2 py-1 text-xs" aria-label="Next style" onClick={() => changePattern(1)} disabled={disabled()}>›</button>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button class={cn('rounded border px-2 py-1 text-xs', current().rateMode === 'sync' ? 'border-blue-400/30 bg-blue-500/20 text-blue-300' : 'border-border bg-muted')} onClick={() => props.onChange({ rateMode: 'sync' })} disabled={disabled()}>Sync</button>
        <button class={cn('rounded border px-2 py-1 text-xs', current().rateMode === 'free' ? 'border-blue-400/30 bg-blue-500/20 text-blue-300' : 'border-border bg-muted')} onClick={() => props.onChange({ rateMode: 'free' })} disabled={disabled()}>Free</button>
        {current().rateMode === 'sync'
          ? <select class="rounded border border-border bg-muted px-2 py-1 text-xs" aria-label="Arpeggiator rate" value={current().rate} onChange={(event) => {
            const rate = ARPEGGIATOR_RATES.find((item) => item === event.currentTarget.value)

            if (rate) props.onChange({ rate })
          }} disabled={disabled()}><For each={rates}>{(rate) => <option value={rate.value}>{rate.label}</option>}</For></select>
          : <Knob label="ms" valueLabel={`${Math.round(current().freeMs)} ms`} value={current().freeMs} min={1} max={1000} step={1} onValueChange={(freeMs) => props.onChange({ freeMs })} disabled={disabled()} />}
      </div>
      <div class="self-start"><button class={cn('rounded border border-border px-2 py-1 text-xs', props.params.hold ? 'bg-blue-500/20 text-blue-300' : 'bg-muted text-muted-foreground')} onClick={() => props.onChange({ hold: !props.params.hold })} disabled={disabled()} title="Hold latches live input keys">HOLD</button></div>
      </div>
      <div class="grid shrink-0 grid-cols-4 items-center justify-items-center gap-3 px-3 py-2">
        <Knob label="Gate" percent valueLabel={formatDevicePercent(current().gate)} value={current().gate} min={0.1} max={2} step={0.01} onValueChange={(gate) => props.onChange({ gate })} disabled={disabled()} />
        <Knob label="Distance" valueLabel={`${current().distance} st`} value={current().distance} min={-48} max={48} step={1} onValueChange={(distance) => props.onChange({ distance })} disabled={disabled()} />
        <Knob label="Steps" valueLabel={String(current().steps)} value={current().steps} min={0} max={16} step={1} onValueChange={(steps) => props.onChange({ steps })} disabled={disabled()} />
        <Knob label="Offset" valueLabel={String(current().patternOffset)} value={current().patternOffset} min={-16} max={16} step={1} onValueChange={(patternOffset) => props.onChange({ patternOffset })} disabled={disabled()} />
      </div>
      <div class="flex w-64 shrink-0 flex-col justify-between px-3 py-2">
      <div class="flex items-center justify-between gap-2">
        <label class="flex items-center gap-1 text-xs">Retrigger <select class="rounded border border-border bg-muted" value={current().retrigger} onChange={(event) => {
          const value = event.currentTarget.value

          if (value === 'off' || value === 'note' || value === 'beat') props.onChange({ retrigger: value })
        }} disabled={disabled()}><option value="off">Off</option><option value="note">Note</option><option value="beat">Beat</option></select></label>
        <Show when={current().retrigger === 'beat'}><Knob label="Interval" valueLabel={String(current().interval)} value={current().interval} min={0.25} max={16} step={0.25} onValueChange={(interval) => props.onChange({ interval })} disabled={disabled()} /></Show>
      </div>
      <div class="flex items-center justify-between gap-3">
        <label class="flex items-center gap-1 text-xs">Repeats <input class="w-14 rounded border border-border bg-muted px-1" type="number" min="1" value={current().repeats ?? ''} placeholder="∞" onChange={(event) => props.onChange({ repeats: event.currentTarget.value === '' ? null : Number(event.currentTarget.value) })} disabled={disabled()} /></label>
      </div>
      <div class="flex items-center justify-between gap-3">
        <label class="flex items-center gap-1 text-xs"><input type="checkbox" checked={current().velocityEnabled} onChange={(event) => props.onChange({ velocityEnabled: event.currentTarget.checked })} disabled={disabled()} />Velocity</label>
        <Show when={current().velocityEnabled}>
          <Knob label="Decay" valueLabel={`${current().velocityDecay} steps`} value={current().velocityDecay} min={0} max={32} step={1} onValueChange={(velocityDecay) => props.onChange({ velocityDecay })} disabled={disabled()} />
          <Knob label="Target" percent valueLabel={formatDevicePercent(current().velocityTarget)} value={current().velocityTarget} min={0} max={1} step={0.01} onValueChange={(velocityTarget) => props.onChange({ velocityTarget })} disabled={disabled()} />
        </Show>
      </div>
      </div>
      </div>
    </EffectShell>
  )
}
