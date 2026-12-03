import { For } from 'solid-js'
import EffectShell from '~/components/effects/EffectShell'
import Knob from '~/components/ui/knob'
import type {
  ArpeggiatorParams,
} from '@daw-browser/shared'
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

const PATTERNS: { value: ArpeggiatorParams['pattern']; label: string }[] = [
  { value: 'up', label: 'Up' },
  { value: 'down', label: 'Down' },
  { value: 'updown', label: 'Up/Down' },
  { value: 'random', label: 'Random' },
]

const RATES: { value: ArpeggiatorParams['rate']; label: string }[] = [
  { value: '1/4', label: '1/4' },
  { value: '1/8', label: '1/8' },
  { value: '1/16', label: '1/16' },
  { value: '1/32', label: '1/32' },
]

export default function Arpeggiator(props: ArpeggiatorProps) {
  return (
    <EffectShell
      title="Arpeggiator"
      typeLabel="MIDI"
      enabled={props.params.enabled}
      onToggleEnabled={props.onToggleEnabled}
      onReset={props.onReset}
      disabled={props.disabled}
      class={cn('min-w-72', props.class)}
      titleActions={
        <button
          class={cn(
            'border border-border px-1.5 py-0.5 text-2xs transition-colors',
            props.params.hold
              ? 'border-blue-400/30 bg-blue-500/20 text-blue-300'
              : 'bg-muted text-muted-foreground',
          )}
          onClick={() => props.onChange({ hold: !props.params.hold })}
          disabled={props.disabled || !props.params.enabled}
          title="Hold: Keep the played keys arpeggiating after release until the next chord. Live input only"
        >
          HOLD
        </button>
      }
    >
      {/* Pattern Selector */}
      <div class="px-2 py-2 border-b border-border/50">
        <div class="text-2xs text-muted-foreground mb-1 text-center">Pattern</div>
        <div class="flex items-center justify-center gap-1">
          <For each={PATTERNS}>
            {(pat) => (
              <button
                class={cn(
                  'border border-border px-2 py-1 text-xs transition-colors',
                  props.params.pattern === pat.value
                    ? 'border-blue-400/30 bg-blue-500/20 text-blue-300'
                    : 'bg-muted text-muted-foreground hover:bg-secondary',
                )}
                onClick={() => props.onChange({ pattern: pat.value })}
                disabled={props.disabled || !props.params.enabled}
              >
                {pat.label}
              </button>
            )}
          </For>
        </div>
      </div>

      {/* Rate Selector */}
      <div class="px-2 py-2 border-b border-border/50">
        <div class="text-2xs text-muted-foreground mb-1 text-center">Rate</div>
        <div class="flex items-center justify-center gap-1">
          <For each={RATES}>
            {(r) => (
              <button
                class={cn(
                  'border border-border px-2 py-1 font-mono text-xs transition-colors',
                  props.params.rate === r.value
                    ? 'border-blue-400/30 bg-blue-500/20 text-blue-300'
                    : 'bg-muted text-muted-foreground hover:bg-secondary',
                )}
                onClick={() => props.onChange({ rate: r.value })}
                disabled={props.disabled || !props.params.enabled}
              >
                {r.label}
              </button>
            )}
          </For>
        </div>
      </div>

      {/* Controls */}
      <div class="px-3 py-3 flex flex-1 items-center justify-evenly gap-4">
        <Knob
          label="Octaves"
          valueLabel={String(props.params.octaves)}
          value={props.params.octaves}
          min={1}
          max={4}
          step={1}
          onValueChange={(octaves) => props.onChange({ octaves })}
          disabled={props.disabled || !props.params.enabled}
        />
        <Knob
          label="Gate"
          valueLabel={formatDevicePercent(props.params.gate)}
          value={props.params.gate}
          min={0.1}
          max={1.0}
          step={0.05}
          onValueChange={(gate) => props.onChange({ gate })}
          disabled={props.disabled || !props.params.enabled}
        />
      </div>
    </EffectShell>
  )
}
