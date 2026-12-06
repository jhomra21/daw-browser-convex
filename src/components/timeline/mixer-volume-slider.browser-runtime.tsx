import '~/index.css'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import MixerVolumeSlider from '~/components/timeline/MixerVolumeSlider'

const results: Record<string, boolean> = {}

const mount = (initial = 1, disabled = false) => {
  const previews: number[] = []
  const commits: Array<[number, number]> = []
  const host = document.createElement('div')
  document.body.append(host)

  render(() => (
    <MixerVolumeSlider
      value={initial}
      disabled={disabled}
      automated={false}
      ariaLabel="Track volume"
      title="Track volume"
      mapTargetKey="track-1"
      onSelect={() => undefined}
      onPreview={(value) => previews.push(value)}
      onCommit={(value, previous) => commits.push([value, previous])}
      onCancel={() => undefined}
      onReset={() => undefined}
    />
  ), host)

  return {
    commits,
    host,
    previews,
    slider: host.querySelector<HTMLInputElement>('input[type="range"]'),
    value: () => host.querySelector('output')?.textContent ?? '',
  }
}

const key = (slider: HTMLInputElement | null, type: 'keydown' | 'keyup', keyName: string) => {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: keyName })
  slider?.dispatchEvent(event)

  return event.defaultPrevented
}

{
  const control = mount()
  control.slider?.focus()

  for (const character of ['-', '6', '.', '0', 'd', 'B']) key(control.slider, 'keydown', character)
  flush()
  results['typed-volume-draft-is-visible'] = control.value() === '-6.0dB' && control.commits.length === 0
  key(control.slider, 'keydown', 'Enter')
  flush()
  results['typed-volume-commits-through-mixer-curve'] = control.commits.length === 1
    && control.commits[0]?.[0] === 0.5
    && control.commits[0]?.[1] === 1
    && control.previews.length === 1
  results['typed-volume-enter-keeps-focus'] = document.activeElement === control.slider
}

{
  const control = mount(1)
  control.slider?.focus()

  for (const character of ['9', 'd', 'B']) key(control.slider, 'keydown', character)
  flush()
  key(control.slider, 'keydown', 'Enter')
  flush()
  results['typed-volume-clamps-at-six-db'] = control.commits[0]?.[0] === 2
}

{
  const control = mount(1, true)
  control.slider?.focus()
  key(control.slider, 'keydown', '2')
  flush()
  key(control.slider, 'keydown', 'Enter')
  results['disabled-volume-does-not-type'] = control.commits.length === 0 && control.value() === '0.0'
}

{
  const control = mount()
  control.slider?.focus()
  key(control.slider, 'keydown', '2')
  flush()
  key(control.slider, 'keydown', 'Escape')
  flush()
  results['volume-escape-discards-draft-and-keeps-focus'] = control.commits.length === 0 && control.value() === '0.0'
    && document.activeElement === control.slider
}

{
  const control = mount()
  control.slider?.focus()
  key(control.slider, 'keydown', '2')
  flush()
  results['typed-volume-draft-marks-the-slider'] = control.slider?.hasAttribute('data-typed-value-draft') === true
  key(control.slider, 'keydown', 'Escape')
  flush()
  results['typed-volume-draft-clears-the-marker'] = control.slider?.hasAttribute('data-typed-value-draft') === false
}

Object.defineProperty(window, '__browserFixtureResults', { value: results })
