import { render } from '@solidjs/web'
import { createSignal, flush } from 'solid-js'
import Knob from '~/components/ui/knob'
import MixerPanField from '~/components/timeline/MixerPanField'
import MixerVolumeSlider from '~/components/timeline/MixerVolumeSlider'

const values = { knob: 25, percent: 0.25, pan: 0, volume: 1 }
const [knobValue, setKnobValue] = createSignal(values.knob)
const [percentValue, setPercentValue] = createSignal(values.percent)
const [panValue, setPanValue] = createSignal(values.pan)
const [volumeValue, setVolumeValue] = createSignal(values.volume)
const host = document.createElement('main')

document.body.append(host)

render(() => (
  <>
    <Knob value={knobValue()} min={0} max={100} step={1} ariaLabel="Device amount" unit="%" onValueChange={setKnobValue} />
    <Knob percent value={percentValue()} min={0} max={1} step={0.01} ariaLabel="Device percent" valueLabel={`${percentValue() * 100}%`} onValueChange={setPercentValue} />
    <MixerPanField value={panValue()} disabled={false} automated={false} ariaLabel="Track pan" title="Track pan" mapTargetKey="track-1"
      onSelect={() => undefined} onPreview={setPanValue} onCommit={setPanValue} onCancel={setPanValue} />
    <MixerVolumeSlider value={volumeValue()} disabled={false} automated={false} ariaLabel="Track volume" title="Track volume" mapTargetKey="track-1"
      onSelect={() => undefined} onPreview={setVolumeValue} onCommit={setVolumeValue} onCancel={setVolumeValue} onReset={() => undefined} />
  </>
), host)

flush()

Object.defineProperty(window, '__browserFixtureReady', { value: true })

Object.defineProperty(window, '__focusFixtureValues', {
  value: () => ({ knob: knobValue(), percent: percentValue(), pan: panValue(), volume: volumeValue() }),
})
