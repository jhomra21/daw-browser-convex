import DeviceRow, { GuidePart } from '~/components/devices/device-row'

export default function InstrumentsSection() {
  return (
    <section id="instruments" class="mx-auto mt-16 max-w-6xl" aria-labelledby="instruments-heading">
      <h2 id="instruments-heading" class="mb-4 text-2xl font-semibold">Instruments &amp; MIDI</h2>
      <div class="space-y-3">
        <DeviceRow id="synth" title="Synth" description="Two-oscillator subtractive synthesizer">
          <GuidePart title="What it does">Makes sound from two oscillators and a noise source, shapes it with a filter, and moves it with envelopes, an LFO and a modulation section.</GuidePart>
          <GuidePart title="When to use it">For basses, leads, pads and plucks, and for learning how a classic synthesizer works.</GuidePart>
          <GuidePart title="How to use it">Pick a waveform (Sin, Sq, Saw or Tri) for each oscillator and set Level, Shape, Octave, Semitone and Detune. In Filter choose a type, a 12 or 24 dB slope, and set Cutoff and Res. The Amp Env and Filter Env tabs shape how the sound starts and fades. LFO moves pitch, filter, volume or pan. Mod routes a source such as Velocity or Modwheel to a destination, and Voice / Out has Voices, Glide, Drift and output Gain.</GuidePart>
        </DeviceRow>
        <DeviceRow id="sampler" title="Sampler" description="Sampler with Simpler and Zones views">
          <GuidePart title="What it does">Plays your own recordings across the keyboard, either one sample in Simpler view or many in Zones view.</GuidePart>
          <GuidePart title="When to use it">To play a recorded instrument, a vocal chop or any sound from a file, and to build a multi-sampled instrument from several recordings.</GuidePart>
          <GuidePart title="How to use it">Drop samples onto the panel to add zones. In Simpler view drag the Start and End markers, turn on Loop with a Fade, and set Gain, Pan, Transpose and Detune. Classic and 1-Shot change how it plays, and Voices and Retrig set how notes overlap. The Filter, envelopes and LFO shape the tone. In Zones view each zone has its own key range, velocity range, root note and play mode (One shot, Loop or Xfade). Until you add samples the panel is empty.</GuidePart>
        </DeviceRow>
        <DeviceRow id="drum-rack" title="Drum Rack" description="Sixteen sample pads on MIDI notes">
          <GuidePart title="What it does">Gives each MIDI note its own sample, so a whole drum kit lives in one instrument, with sixteen pads in view at a time.</GuidePart>
          <GuidePart title="When to use it">To program beats from one-shot drum samples, or to play any set of sounds from a pad controller or the keyboard.</GuidePart>
          <GuidePart title="How to use it">Drop a sample on a pad, then select the pad to set its Gain, Pan, Tune, Detune, Attack, Hold, Decay and Vel&gt;Vol. Solo, Mute and Reverse apply to that pad. Mode chooses Trig or Gate, and Choke lets one pad cut off another, such as an open hi-hat. Interpol sets the quality of pitch shifting. The panel starts with empty pads.</GuidePart>
        </DeviceRow>
        <DeviceRow id="granular" title="Granular" description="Granular sample instrument">
          <GuidePart title="What it does">Breaks one sample into very short grains and replays them, so you can stretch, scatter or freeze it.</GuidePart>
          <GuidePart title="When to use it">For evolving pads, textures and drones from any recording, and for effects that a normal sampler cannot make.</GuidePart>
          <GuidePart title="How to use it">Drop a sample on the panel. Position sets where grains are taken and Spray scatters them around it. Scan moves the position over time at the chosen Speed and Distance, with Loop, and Freeze holds it. Size, Shape, Density, Jitter and Reverse shape the grains. Transpose, Key and Spread set pitch and stereo width, and the amp envelope shapes each note. Without a sample the panel shows an empty source.</GuidePart>
        </DeviceRow>
        <DeviceRow id="arpeggiator" title="Arpeggiator" description="MIDI arpeggiator">
          <GuidePart title="What it does">Turns the notes you hold into a repeating pattern, one note at a time.</GuidePart>
          <GuidePart title="When to use it">To make a rhythmic part from a chord, for classic synth sequences, or to add movement to a pad or bass.</GuidePart>
          <GuidePart title="How to use it">Put it before an instrument. Pick a style with the arrows or the menu: Up, Down, Up & Down, Converge, Diverge, Pinky, Thumb, Play Order, Chord Trigger and three Random styles (Random, Random Other and Random Once). Rate is Sync, from 1/1 to 1/64 with dotted and triplet values, or Free in milliseconds. Gate sets how long each note lasts, from 10% to 200%. Steps repeats the pattern and Distance sets how far each repeat moves, in semitones, so Steps 1 with Distance 12 adds one octave. Offset shifts where the pattern starts. Retrigger restarts it on each new note or at a Beat Interval, Repeats stops it after a set number of cycles, and Velocity fades the notes by a Decay toward a Target. Hold keeps played keys arpeggiating after you let go, until the next chord.</GuidePart>
        </DeviceRow>
      </div>
    </section>
  )
}
