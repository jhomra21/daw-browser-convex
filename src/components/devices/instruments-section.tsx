import DeviceRow, { GuidePart } from '~/components/devices/device-row'

export default function InstrumentsSection() {
  return (
    <section id="instruments" class="mx-auto mt-16 max-w-6xl" aria-labelledby="instruments-heading">
      <h2 id="instruments-heading" class="mb-4 text-2xl font-semibold">Instruments &amp; MIDI</h2>
      <div class="space-y-3">
        <DeviceRow id="synth" title="Synth" description="Two-oscillator synthesizer">
          <GuidePart title="What it does">Makes sound from two oscillators and noise, shapes it with a filter, and moves it with envelopes and an LFO.</GuidePart>
          <GuidePart title="When to use it">For basses, leads, pads and plucks.</GuidePart>
          <GuidePart title="How to use it">Pick a waveform for each oscillator. In Filter, set Cutoff and Res. The Amp Env and Filter Env tabs shape how the sound starts and fades.</GuidePart>
        </DeviceRow>
        <DeviceRow id="sampler" title="Sampler" description="Play your own recordings">
          <GuidePart title="What it does">Plays your own recordings across the keyboard.</GuidePart>
          <GuidePart title="When to use it">To play a recorded instrument, a vocal chop or any sound from a file.</GuidePart>
          <GuidePart title="How to use it">Drop a sample on the panel. In Simpler view, drag the Start and End markers and turn on Loop. In Zones view, set a key range for each sample.</GuidePart>
        </DeviceRow>
        <DeviceRow id="drum-rack" title="Drum Rack" description="Sixteen sample pads">
          <GuidePart title="What it does">Gives each MIDI note its own sample, so a whole drum kit lives in one instrument.</GuidePart>
          <GuidePart title="When to use it">To program beats from drum samples.</GuidePart>
          <GuidePart title="How to use it">Drop a sample on a pad, then select the pad to set its Gain, Pan and Tune. Choke lets one pad cut off another, such as an open hi-hat.</GuidePart>
        </DeviceRow>
        <DeviceRow id="granular" title="Granular" description="Turn a sample into textures">
          <GuidePart title="What it does">Breaks a sample into tiny grains and replays them, so you can stretch, scatter or freeze it.</GuidePart>
          <GuidePart title="When to use it">For evolving pads, textures and drones from any recording.</GuidePart>
          <GuidePart title="How to use it">Drop a sample on the panel. Position sets where grains are taken and Spray scatters them. Freeze holds the sound.</GuidePart>
        </DeviceRow>
        <DeviceRow id="arpeggiator" title="Arpeggiator" description="Turn chords into patterns">
          <GuidePart title="What it does">Turns the notes you hold into a repeating pattern.</GuidePart>
          <GuidePart title="When to use it">To make a rhythm from a chord, or add movement to a pad or bass.</GuidePart>
          <GuidePart title="How to use it">Put it before an instrument. Pick a style, then set Rate for the speed and Gate for the note length. Hold keeps the pattern going after you let go.</GuidePart>
        </DeviceRow>
      </div>
    </section>
  )
}
