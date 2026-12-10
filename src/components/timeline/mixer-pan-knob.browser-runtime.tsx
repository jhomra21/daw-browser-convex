// Page side of the pan knob E2E (driver: mixer-pan-knob.browser.test.ts). The knob is mounted alone, with its callbacks recorded.
//
// How the pan knob could fail, and the scenario that catches each
// - the text is not Live's "C", "25L", "50R"                                  -> text-of-*
// - double-click does not return the pan to centre in one commit             -> double-click-*
// - every drag tick is committed (one undo entry per tick), or none is        -> drag-previews-every-tick-and-commits-once-on-release, drag-commits-nothing-before-release
// - Shift does not make the drag finer                                       -> shift-drag-moves-less
// - an arrow key does not step the pan, or commits per repeat                -> arrow-key-*
// - the fill does not grow from the centre toward the side the pan is on     -> fill-*
// - a disabled knob still moves                                              -> disabled-knob-ignores-*
import '~/index.css'
import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import MixerPanField from '~/components/timeline/MixerPanField'

const results: Record<string, boolean> = {}

// A dispatched pointerdown has no live pointer to capture, which would throw inside the knob's drag start.
HTMLElement.prototype.setPointerCapture = () => undefined

type Calls = { selects: number; previews: number[]; commits: Array<[number, number]>; cancels: number[] }

const mount = (initial: number, disabled = false) => {
  const calls: Calls = { selects: 0, previews: [], commits: [], cancels: [] }
  const [value, setValue] = createSignal(initial)
  const host = document.createElement('div')

  document.body.append(host)

  render(() => (
    <MixerPanField
      value={value()}
      disabled={disabled}
      automated={false}
      ariaLabel="Track 1 pan"
      title="Track 1 pan"
      mapTargetKey="track-1"
      onSelect={() => { calls.selects += 1 }}
      onPreview={(next) => { calls.previews.push(next); setValue(next) }}
      onCommit={(next, previous) => { calls.commits.push([next, previous]); setValue(next) }}
      onCancel={(previous) => { calls.cancels.push(previous); setValue(previous) }}
    />
  ), host)
  flush()

  const knob = host.querySelector<HTMLElement>('[role="slider"]')
  const text = () => host.querySelector('output')?.textContent ?? ''

  return { calls, knob, text, host }
}

const pointer = (target: EventTarget | null | undefined, type: string, init: PointerEventInit) => target?.dispatchEvent(new PointerEvent(type, {
  bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', ...init,
}))

const drag = (knob: HTMLElement | null, moves: number[], init: PointerEventInit = {}) => {
  pointer(knob, 'pointerdown', { clientX: 100, clientY: 200, ...init })

  for (const y of moves) pointer(window, 'pointermove', { clientX: 100, clientY: y, ...init })
}

const release = (y: number, init: PointerEventInit = {}) => pointer(window, 'pointerup', { clientX: 100, clientY: y, ...init })
const key = (knob: HTMLElement | null, type: 'keydown' | 'keyup', name: string) => knob?.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name }))

for (const [pan, expected] of [[-1, '100L'], [-0.25, '25L'], [0, 'C'], [0.5, '50R'], [1, '100R']] as const) {
  results[`text-of-${pan}`] = mount(pan).text() === expected
}

{
  const fill = (pan: number) => {
    const bar = mount(pan).host.querySelector<HTMLElement>('[data-slider-fill]')

    return [bar?.style.left, bar?.style.width]
  }

  results['fill-grows-right-from-the-centre'] = fill(0.5).join() === '50%,25%'
  results['fill-grows-left-from-the-centre'] = fill(-0.5).join() === '25%,25%'
  results['fill-is-empty-at-the-centre'] = fill(0)[1] === '0%'
}

{
  const { calls, knob } = mount(0.6)

  knob?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  results['double-click-resets-to-centre-in-one-commit'] = calls.commits.length === 1 && calls.commits[0]?.[0] === 0 && calls.commits[0]?.[1] === 0.6
}

{
  const { calls, knob } = mount(0)

  drag(knob, [190, 180, 170, 160, 150])
  results['drag-commits-nothing-before-release'] = calls.previews.length === 5 && calls.commits.length === 0
  release(150)
  const last = calls.previews.at(-1)
  results['drag-previews-every-tick-and-commits-once-on-release'] = calls.previews.length === 5 && calls.commits.length === 1 && last !== undefined && last > 0 && calls.commits[0]?.[0] === last && calls.commits[0]?.[1] === 0
}

{
  const { calls, knob } = mount(0)

  drag(knob, [100])
  release(100)
  const coarse = calls.previews.at(-1) ?? 0
  const fine = mount(0)

  drag(fine.knob, [100], { shiftKey: true })
  release(100, { shiftKey: true })
  results['shift-drag-moves-less'] = coarse > 0 && (fine.calls.previews.at(-1) ?? 0) > 0 && (fine.calls.previews.at(-1) ?? 0) < coarse / 5
}

{
  const { calls, knob } = mount(0)

  knob?.focus()
  key(knob, 'keydown', 'ArrowRight')
  key(knob, 'keyup', 'ArrowRight')
  results['arrow-key-steps-one-unit-and-commits-once'] = calls.previews.at(-1) === 0.01 && calls.commits.length === 1 && calls.commits[0]?.[0] === 0.01 && calls.commits[0]?.[1] === 0
}

{
  const { calls, knob, text } = mount(0.5, true)

  drag(knob, [150, 100])
  release(100)
  key(knob, 'keydown', 'ArrowLeft')
  key(knob, 'keyup', 'ArrowLeft')
  knob?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  results['disabled-knob-ignores-pointer-keys-and-double-click'] = calls.previews.length === 0 && calls.commits.length === 0 && text() === '50R'
  results['disabled-knob-says-so'] = knob?.getAttribute('aria-disabled') === 'true'
}

{
  const { calls, knob, text } = mount(0)

  knob?.focus()

  for (const character of ['2', '5', 'R']) key(knob, 'keydown', character)
  flush()
  results['typed-pan-draft-is-visible'] = text() === '25R' && calls.commits.length === 0
  key(knob, 'keydown', 'Enter')
  flush()
  results['typed-pan-commits-one-undo-entry'] = calls.commits.length === 1 && calls.commits[0]?.[0] === 0.25
  key(knob, 'keydown', 'ArrowUp')
  flush()
  results['typed-pan-enter-keeps-focus-and-arrows-adjust-one-step'] = document.activeElement === knob
    && calls.previews.at(-1) === 0.26
}

{
  const { calls, knob } = mount(0.25)

  knob?.focus()

  for (const character of ['9', '9', '9', 'L']) key(knob, 'keydown', character)
  flush()
  key(knob, 'keydown', 'Enter')
  flush()
  results['typed-pan-clamps-to-left-edge'] = calls.commits.length === 1 && calls.commits[0]?.[0] === -1

  const discarded = mount(0.25)
  discarded.knob?.focus()
  key(discarded.knob, 'keydown', '9')
  flush()
  key(discarded.knob, 'keydown', 'Escape')
  flush()
  results['typed-pan-escape-discards-and-keeps-focus'] = discarded.calls.commits.length === 0 && discarded.text() === '25R'
    && document.activeElement === discarded.knob
}

{
  const center = mount(-0.25)
  center.knob?.focus()
  key(center.knob, 'keydown', 'C')
  flush()
  key(center.knob, 'keydown', 'Enter')
  flush()
  results['typed-pan-center'] = center.calls.commits.length === 1 && center.calls.commits[0]?.[0] === 0

  const percent = mount(0)
  percent.knob?.focus()

  for (const character of ['-', '2', '5']) key(percent.knob, 'keydown', character)
  flush()
  key(percent.knob, 'keydown', 'Enter')
  flush()
  results['typed-pan-signed-percent'] = percent.calls.commits.length === 1 && percent.calls.commits[0]?.[0] === -0.25
}

Object.defineProperty(window, '__browserFixtureResults', { value: results })
