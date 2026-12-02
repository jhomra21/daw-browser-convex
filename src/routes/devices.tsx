import { createFileRoute } from '@tanstack/solid-router'
import { createSignal, Show } from 'solid-js'

import DevicePlayground from '~/components/devices/device-playground'

export const Route = createFileRoute('/devices')({
  head: () => ({
    meta: [
      { title: 'Devices | Browser DAW' },
      { name: 'description', content: 'Explore the built-in effects, instruments, and MIDI tools in Browser DAW.' },
    ],
  }),
  component: Devices,
})

function DeviceRow(props: {
  id: string
  title: string
  description: string
  guide: string
}) {
  const [expanded, setExpanded] = createSignal(false)

  return (
    <article id={props.id} class="overflow-hidden border border-neutral-800 bg-neutral-900/60">
      <button
        type="button"
        aria-expanded={expanded() ? 'true' : 'false'}
        aria-controls={`${props.id}-details`}
        onClick={() => {
          setExpanded((value) => !value)
        }}
        class="flex w-full flex-col gap-4 p-4 text-left hover:bg-neutral-800/50 sm:flex-row sm:items-center"
      >
        <img
          src={`/devices/${props.id}.png`}
          alt={`${props.title} device panel`}
          class="h-32 w-full shrink-0 border border-neutral-800 bg-neutral-950 object-contain p-2 sm:w-72"
          loading="lazy"
        />
        <span class="min-w-0">
          <span class="block text-lg font-semibold text-neutral-100">{props.title}</span>
          <span class="mt-1 block text-sm text-neutral-400">{props.description}</span>
        </span>
        <span class="ml-auto hidden text-sm text-neutral-500 sm:block">{expanded() ? '−' : '+'}</span>
      </button>
      <Show when={expanded()}>
        <div id={`${props.id}-details`} class="border-t border-neutral-800 p-5" data-device-panel={props.id}>
          <h3 class="text-sm font-semibold uppercase tracking-wider text-neutral-300">Musical guide</h3>
          <p class="mt-3 max-w-3xl text-sm leading-6 text-neutral-400">{props.guide}</p>
          <div class="mt-5 overflow-x-auto border border-neutral-800 bg-neutral-950">
            <div data-device-playground={props.id} class="mx-auto flex w-max bg-neutral-950 p-4">
              <DevicePlayground id={props.id} />
            </div>
          </div>
        </div>
      </Show>
    </article>
  )
}

function Devices() {
  return (
    <main class="min-h-screen bg-gradient-to-b from-neutral-950 to-neutral-900 px-4 pb-20 text-neutral-100">
      <header class="mx-auto max-w-6xl pt-16 pb-12">
        <a href="/about" class="text-sm text-neutral-400 hover:text-white">← About</a>
        <p class="mt-8 text-sm uppercase tracking-widest text-neutral-400">The device library</p>
        <h1 class="mt-3 text-4xl font-semibold tracking-tight sm:text-6xl">Shape your sound.</h1>
        <p class="mt-4 max-w-2xl text-neutral-300">Browse the built-in effects and instruments. Open any device for a quick musical guide and panel preview.</p>
      </header>
      <section class="mx-auto max-w-6xl" aria-labelledby="effects-heading">
        <h2 id="effects-heading" class="mb-4 text-2xl font-semibold">Effects</h2>
        <div class="space-y-3">
          <DeviceRow id="utility" title="Utility" description="Gain, pan, width, and utility routing" guide="Use Utility to set level, balance, stereo width, or mono compatibility after other processing. Adjust gain to match levels, then use width and bass mono to manage the stereo image." />
          <DeviceRow id="eq" title="EQ" description="Eight-band parametric equalizer" guide="Shape the tonal balance with up to eight filter bands. Cut resonances or unwanted low end first, then use gentle boosts to bring forward useful detail." />
          <DeviceRow id="autofilter" title="Auto Filter" description="Envelope and LFO filter modulation" guide="Sweep a filter with an LFO or let the input envelope move its frequency. Use a slow synced rate for evolving motion, or add envelope amount for a filter that responds to playing dynamics." />
          <DeviceRow id="gate" title="Gate" description="Gate and expander dynamics processor" guide="Reduce quiet signal between notes while keeping louder passages intact. Set the threshold just above the unwanted noise, then shape the return and timing so the gate follows the performance naturally." />
          <DeviceRow id="compressor" title="Compressor" description="Dynamics compression and expansion" guide="Control level differences by reducing signal above the threshold. Set ratio and timing for the movement you want, then use output gain to restore the level." />
          <DeviceRow id="saturator" title="Saturator" description="Drive and waveshaping" guide="Add harmonic weight by driving the signal into a chosen curve. Increase drive for more color, then balance the output and mix to keep the effect in proportion." />
          <DeviceRow id="limiter" title="Limiter" description="True-peak output limiting" guide="Catch peaks that would otherwise exceed the chosen ceiling. Place it near the end of a chain and adjust the ceiling and release while listening for unwanted pumping." />
          <DeviceRow id="lofi" title="LoFi" description="Bit depth and sample-rate reduction" guide="Lower bit depth or sample rate to roughen and darken a sound. Use filtering and the mix control to keep the texture focused rather than overwhelming the source." />
          <DeviceRow id="chorus" title="Chorus" description="Stereo chorus modulation" guide="Create a wider, thicker sound from modulated delayed voices. Keep the depth subtle for gentle width, or increase it for an obvious pitch-wavering chorus." />
          <DeviceRow id="flanger" title="Flanger" description="Feedback flanger modulation" guide="A short modulated delay and feedback create moving comb-filter sweeps. Slow the rate for broad movement; raise feedback carefully for a sharper, more resonant effect." />
          <DeviceRow id="phaser" title="Phaser" description="Multi-stage phase modulation" guide="Moving phase notches give a swirling, hollow character. Change the modulation rate and depth to set the motion, then blend the effect to taste." />
          <DeviceRow id="tremolo" title="Tremolo" description="Amplitude modulation" guide="Tremolo rhythmically changes loudness. Sync the modulation to the song for a pulse that locks to the beat, or use a free rate for less predictable movement." />
          <DeviceRow id="autopan" title="Auto Pan" description="Stereo amplitude panning" guide="Move a sound across the stereo field with rhythmic amplitude changes. Choose a rate and depth that complement the arrangement, and use a synced rate for tempo-locked movement." />
          <DeviceRow id="ensemble" title="Ensemble" description="Multi-voice stereo modulation" guide="Thicken a part with several modulated voices spread across the stereo field. Use modest depth for a fuller sustained sound or more movement for a pronounced ensemble character." />
          <DeviceRow id="delay" title="Delay" description="Synchronized or free-time echo" guide="Add repeats that answer the source or fill spaces between phrases. Set the delay time to the groove, then tune feedback and mix so repeats support rather than crowd the part." />
          <DeviceRow id="reverb" title="Reverb" description="Algorithmic room and space reverb" guide="Place a sound in an artificial space. Choose a decay and tone that fit the source, and use the dry/wet balance to keep the original sound clear." />
          <DeviceRow id="spectral" title="Spectral" description="FFT spectral processing and freeze" guide="Shape sound in the frequency domain with modes including freeze, gate, morph, shift/blur, HPSS, and noise reduction. Use the mode and its dedicated controls to target the texture you want." />
          <DeviceRow id="spectrum" title="Spectrum" description="Spectrum and spectrogram analyzer" guide="Inspect how energy is distributed across frequency or time. Use the display to identify tonal balance and resonances while adjusting other devices; it analyzes rather than changes the signal." />
        </div>
      </section>
      <section id="instruments" class="mx-auto mt-16 max-w-6xl" aria-labelledby="instruments-heading">
        <h2 id="instruments-heading" class="mb-4 text-2xl font-semibold">Instruments &amp; MIDI</h2>
        <div class="space-y-3">
          <DeviceRow id="synth" title="Synth" description="Polyphonic subtractive synthesizer" guide="Build a sound from oscillators, shape its tone with the filter, and use the envelopes to control how it starts and fades. Start with oscillator balance and filter cutoff, then refine the movement and voice settings." />
          <DeviceRow id="sampler" title="Sampler" description="Key-zone sample instrument" guide="Map samples across playable key zones and shape their playback with the instrument controls. Add samples to zones, set their note ranges, and adjust playback and filtering to fit the part." />
          <DeviceRow id="drum-rack" title="Drum Rack" description="MIDI drum rack with sample pads" guide="Assign samples to MIDI-note pads and build a kit in one instrument. Select a pad to tune its level, pan, pitch, and envelope; empty pads remain ready for sample assignment." />
          <DeviceRow id="granular" title="Granular" description="Granular sample instrument" guide="Rebuild a sample from tiny grains for stretched, scattered, or textural sounds. Load a source, then explore grain size, density, scan position, pitch, and stereo spread." />
          <DeviceRow id="arpeggiator" title="Arpeggiator" description="MIDI note pattern generator" guide="Turn held notes or chords into a repeating note pattern. Set the order, rate, range, and gate to shape the pulse, then play a chord to hear the pattern in context." />
        </div>
      </section>
    </main>
  )
}
