import { For, onSettled, type Component } from 'solid-js'
import { cn } from '~/lib/utils'
import { formatDeviceDb } from '~/lib/device-value-format'
import { deviceKey, reductionOf, stageOf, useDevicePainter, useDeviceSignal, type DeviceRef } from '~/components/effects/device-signal'
import { meterSettled, silentMeter, stepMeter, stepReduction, type MeterLevel } from '~/components/effects/device-ballistics'

// Everything here paints by writing a transform or an opacity from a painter the device signal runs on the shared frame loop; no
// report goes through a Solid signal.

const sides = ['left', 'right'] as const
const reductionRangeDb = 30
const padFlashMs = 300
const maxPlayheads = 8

// The thin stereo meter in the gap between two devices: after device N it shows N's output; the first one shows the chain's input.
export const ChainMeter: Component<{ device: DeviceRef; edge: 'input' | 'output' }> = (props) => {
  const fills: HTMLElement[] = []
  const holds: HTMLElement[] = []

  useDevicePainter(() => ({ device: props.device, edge: props.edge }), ({ device, edge }) => {
    const states: MeterLevel[] = [silentMeter, silentMeter]
    const drawn = [-1, -1]
    const drawnHold = [-1, -1]

    return (frame) => {
      const level = stageOf(frame.chain, device)?.[edge]
      let busy = false

      for (const [index, side] of sides.entries()) {
        const peak = level?.peak[side] ?? 0
        const state = stepMeter(states[index] ?? silentMeter, peak, frame.dtMs, frame.nowMs)
        const fill = fills[index]
        const hold = holds[index]

        states[index] = state
        busy ||= !meterSettled(state, peak)

        if (fill && state.level !== drawn[index]) {
          drawn[index] = state.level
          fill.style.transform = `scaleY(${state.level.toFixed(3)})`
        }

        if (hold && state.hold !== drawnHold[index]) {
          drawnHold[index] = state.hold
          hold.style.transform = `translateY(${((1 - state.hold) * 100).toFixed(2)}%)`
          hold.style.opacity = state.hold > 0.01 ? '1' : '0'
        }
      }

      return busy
    }
  })

  return (
    <div
      data-device-meter={props.edge}
      aria-hidden="true"
      class={cn('flex w-1.5 shrink-0 gap-px self-stretch', props.edge === 'input' ? '-mr-2' : '-mx-2')}
    >
      <For each={sides} keyed={false}>{(side, index) => (
        <div class="relative flex-1 overflow-hidden bg-muted" data-side={side()}>
          <div data-meter-fill ref={(element) => { fills[index] = element }} class="absolute inset-0 origin-bottom bg-cyan-500 will-change-transform" style={{ transform: 'scaleY(0)' }} />
          <div ref={(element) => { holds[index] = element }} class="absolute inset-0 will-change-transform" style={{ transform: 'translateY(100%)', opacity: 0 }}>
            <div class="h-px bg-foreground/80" />
          </div>
        </div>
      )}</For>
    </div>
  )
}

// The gain a Gate, Compressor or Limiter takes off: the number and a bar that grows from the right.
export const GainReduction: Component<{ device: DeviceRef; class?: string }> = (props) => {
  let readout: HTMLElement | undefined
  let fill: HTMLElement | undefined

  useDevicePainter(() => props.device, (device) => {
    let reduction = 0
    let drawn = -1
    let drawnTenths = 0

    return (frame) => {
      const target = reductionOf(stageOf(frame.chain, device))

      reduction = stepReduction(reduction, target, frame.dtMs)
      const scale = Math.min(1, reduction / reductionRangeDb)
      const tenths = Math.round(reduction * 10)

      if (fill && scale !== drawn) {
        drawn = scale
        fill.style.transform = `scaleX(${scale.toFixed(3)})`
      }

      if (readout && tenths !== drawnTenths) {
        drawnTenths = tenths
        readout.textContent = formatDeviceDb(-tenths / 10, 1)
      }

      return reduction !== target
    }
  })

  return (
    <div class={cn('flex flex-col gap-0.5', props.class)}>
      <span data-gain-reduction-readout ref={(element) => { readout = element }} class="font-mono text-2xs leading-tight text-yellow-700 dark:text-yellow-300">{formatDeviceDb(0, 1)}</span>
      <div class="flex h-1 justify-end overflow-hidden bg-muted">
        <div data-gain-reduction-fill={deviceKey(props.device)} ref={(element) => { fill = element }} class="h-full w-full origin-right bg-yellow-500 will-change-transform" style={{ transform: 'scaleX(0)' }} />
      </div>
    </div>
  )
}

// Lit while the instrument has a voice sounding; it sits in the device's title bar.
export const VoiceLamp: Component = () => {
  const signal = useDeviceSignal()
  let lamp: HTMLElement | undefined

  onSettled(() => {
    let lit: boolean | undefined

    return signal?.watch((frame) => {
      const next = (frame.activity?.activeVoices ?? 0) > 0

      if (next !== lit && lamp) {
        lit = next
        lamp.style.opacity = next ? '1' : '0.2'
      }

      return false
    })
  })

  return <span data-voice-lamp ref={(element) => { lamp = element }} aria-hidden="true" title="Voices sounding" class="size-1.5 shrink-0 rounded-full bg-cyan-400 transition-opacity duration-100" style={{ opacity: 0.2 }} />
}

// Covers its pad and flashes when the pad's note is struck, then fades.
export const PadFlash: Component<{ note: number }> = (props) => {
  let flash: HTMLElement | undefined

  useDevicePainter(() => props.note, (note) => {
    let level = 0
    let drawn = 0

    return (frame) => {
      level = frame.noteOns.has(note) ? 1 : Math.max(0, level - frame.dtMs / padFlashMs)

      if (flash && level !== drawn) {
        drawn = level
        flash.style.opacity = level.toFixed(2)
      }

      return level > 0
    }
  })

  return <div data-pad-flash={props.note} ref={(element) => { flash = element }} aria-hidden="true" class="pointer-events-none absolute inset-0 bg-cyan-400/40" style={{ opacity: 0 }} />
}

// One line per sounding voice over a sample display that spans the whole source: a voice at fraction p is p of the display's width in.
export const PlayheadLines: Component = () => {
  const signal = useDeviceSignal()
  const lines: HTMLElement[] = []

  onSettled(() => signal?.watch((frame) => {
    const playheads = frame.activity?.playheads ?? []

    for (const [index, line] of lines.entries()) {
      const playhead = playheads[index]

      if (playhead === undefined) {
        if (line.style.opacity !== '0') line.style.opacity = '0'
      } else {
        line.style.opacity = '1'
        line.style.transform = `translateX(${(playhead * 100).toFixed(2)}%)`
      }
    }

    return false
  }))

  return (
    <div aria-hidden="true" class="pointer-events-none absolute inset-0 overflow-hidden">
      <For each={Array.from({ length: maxPlayheads })} keyed={false}>{(_, index) => (
        <div data-playhead ref={(element) => { lines[index] = element }} class="absolute inset-0 border-l border-cyan-300 transition-transform duration-75 ease-linear will-change-transform" style={{ transform: 'translateX(0%)', opacity: 0 }} />
      )}</For>
    </div>
  )
}
