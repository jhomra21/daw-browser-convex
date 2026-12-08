import { render } from '@solidjs/web'
import { createSignal, flush } from 'solid-js'
import Knob from '~/components/ui/knob'
import { Menubar, MenubarMenu } from '~/components/ui/menubar'
import TempoField from '~/components/timeline/TempoField'
import { NativeMenuTrigger } from '~/components/timeline/toolbar-context'
import { useTransportTempoController } from '~/hooks/useTransportTempoController'
import { formatDeviceDb, formatDeviceFrequency } from '~/lib/device-value-format'
import '~/index.css'

const [bpm, setBpm] = createSignal(120)
const [cutoff, setCutoff] = createSignal(1000)
const [gain, setGain] = createSignal(0)
const host = document.createElement('main')

document.body.append(host)

const tempoCommits: number[] = []
const selectAllClips: string[] = []

// The arrangement's own select-all listens on the window; a focused text field must keep Cmd/Ctrl+A for itself.
window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'a' && !(event.target instanceof HTMLInputElement)) selectAllClips.push('select-all')
})

const Fixture = () => {
  const tempo = useTransportTempoController({
    bpm,
    commitOnRelease: () => false,
    onChangeBpm: (next) => { tempoCommits.push(next); setBpm(next) },
  })

  return (
    <>
      <button type="button" id="before-menu">Before</button>
      <Menubar class="flex items-center gap-1">
        <MenubarMenu value="file"><NativeMenuTrigger label="File" /></MenubarMenu>
      </Menubar>
      <TempoField tempo={{ ...tempo, bpm: bpm() }} />
      <Knob ariaLabel="Cutoff" value={cutoff()} min={20} max={20000} step={1} logarithmic valueLabel={formatDeviceFrequency(cutoff(), 1)} onValueChange={setCutoff} />
      <Knob ariaLabel="Gain" value={gain()} min={-60} max={6} step={0.1} valueLabel={formatDeviceDb(gain(), 1)} onValueChange={setGain} />
    </>
  )
}

render(Fixture, host)
flush()

Object.defineProperty(window, '__browserFixtureReady', { value: true })

Object.defineProperty(window, '__editingBasics', {
  value: () => ({ bpm: bpm(), cutoff: cutoff(), gain: gain(), tempoCommits: [...tempoCommits], selectAllClips: [...selectAllClips] }),
})
