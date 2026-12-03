import DeviceRow, { GuidePart } from '~/components/devices/device-row'

export default function EffectsSection() {
  return (
    <section class="mx-auto max-w-6xl" aria-labelledby="effects-heading">
      <h2 id="effects-heading" class="mb-4 text-2xl font-semibold">Effects</h2>
      <div class="space-y-3">
        <DeviceRow id="utility" title="Utility" description="Gain, pan, width and mono tools">
          <GuidePart title="What it does">Changes level, pan, stereo width and phase without colouring the sound.</GuidePart>
          <GuidePart title="When to use it">To trim a level, narrow a wide sound, flip the phase when two microphones fight, or keep the bass in the centre.</GuidePart>
          <GuidePart title="How to use it">Set Gain and Balance. Width at 100% is the sound as played and 0% is mono. Bass Mono keeps everything below its frequency in the centre.</GuidePart>
        </DeviceRow>
        <DeviceRow id="eq" title="EQ Eight" description="Eight-band EQ">
          <GuidePart title="What it does">Turns frequencies up or down with eight bands.</GuidePart>
          <GuidePart title="When to use it">To cut rumble from a vocal, make room for the kick, or add air to a bright part.</GuidePart>
          <GuidePart title="How to use it">Turn a band on, then drag its point on the graph or set Freq, Gain and Q.</GuidePart>
        </DeviceRow>
        <DeviceRow id="autofilter" title="Auto Filter" description="A filter that moves by itself">
          <GuidePart title="What it does">A filter that sweeps on its own, driven by an LFO, by how loud the sound is, or both.</GuidePart>
          <GuidePart title="When to use it">For filter sweeps, wobbling basses, or drums and pads that open up when you play harder.</GuidePart>
          <GuidePart title="How to use it">Choose a filter type, then set Freq and Res. LFO Amt and Rate set the sweep. Env Amt makes the filter follow the input level.</GuidePart>
        </DeviceRow>
        <DeviceRow id="gate" title="Gate" description="Gate and expander">
          <GuidePart title="What it does">Lets sound through only when it is louder than a level you set.</GuidePart>
          <GuidePart title="When to use it">To remove noise between notes, cut the tail of a reverb, or shorten a drum.</GuidePart>
          <GuidePart title="How to use it">Set Thresh just above the noise. Attack, Hold and Release shape how it opens and closes. Open Sidechain to trigger it from another track.</GuidePart>
        </DeviceRow>
        <DeviceRow id="compressor" title="Compressor" description="Compressor and expander">
          <GuidePart title="What it does">Turns down the loud parts so loud and quiet sit closer together.</GuidePart>
          <GuidePart title="When to use it">To steady a bass or vocal, add punch to drums, or make a sound sit in the mix.</GuidePart>
          <GuidePart title="How to use it">Lower Thresh until the GR meter shows the reduction you want. Ratio, Attack and Release set how it works. Makeup brings the level back. Sidechain lets another track trigger it.</GuidePart>
        </DeviceRow>
        <DeviceRow id="saturator" title="Saturator" description="Warmth and distortion">
          <GuidePart title="What it does">Adds warmth, bite or full distortion.</GuidePart>
          <GuidePart title="When to use it">On drums, bass or a whole mix that sounds too clean.</GuidePart>
          <GuidePart title="How to use it">Pick a Curve and raise Drive. Lower Output to keep the level the same. Dry/Wet blends in the original.</GuidePart>
        </DeviceRow>
        <DeviceRow id="limiter" title="Limiter" description="Stops the level going over a ceiling">
          <GuidePart title="What it does">Stops the sound going over a ceiling you set.</GuidePart>
          <GuidePart title="When to use it">At the end of the Main track to stop clipping, or on a loud sound that must never pass a level.</GuidePart>
          <GuidePart title="How to use it">Set the Ceiling and raise Gain to push the sound into it. Release sets how fast the level comes back, or switch on Auto.</GuidePart>
        </DeviceRow>
        <DeviceRow id="lofi" title="LoFi" description="Rough, crunchy sound">
          <GuidePart title="What it does">Makes a sound rougher, like an old sampler or game console.</GuidePart>
          <GuidePart title="When to use it">For gritty drums, crunchy 8-bit sounds, or a clean part that needs to feel lived-in.</GuidePart>
          <GuidePart title="How to use it">Lower Rate or Bits for a rougher sound. Noise adds hiss. Dry/Wet blends it with the clean sound.</GuidePart>
        </DeviceRow>
        <DeviceRow id="chorus" title="Chorus" description="Chorus and vibrato">
          <GuidePart title="What it does">Mixes the sound with slightly detuned copies so it gets wider and thicker.</GuidePart>
          <GuidePart title="When to use it">To thicken a synth, guitar or pad, or make a lead feel wider.</GuidePart>
          <GuidePart title="How to use it">Choose Chorus, Vibrato or Vintage. Rate sets the speed and Depth sets how far the pitch wobbles. Dry/Wet sets how much you hear.</GuidePart>
        </DeviceRow>
        <DeviceRow id="flanger" title="Flanger" description="Jet-like sweeps">
          <GuidePart title="What it does">Adds a short, moving delay for a sweeping, jet-like sound.</GuidePart>
          <GuidePart title="When to use it">For jet sweeps on drums, guitars or pads, or a metallic sound on a synth.</GuidePart>
          <GuidePart title="How to use it">Choose Flanger or Through-Zero. Rate sets the sweep speed and Depth sets the range. Feedback makes it ring more.</GuidePart>
        </DeviceRow>
        <DeviceRow id="phaser" title="Phaser" description="Soft, swirling movement">
          <GuidePart title="What it does">Sweeps notches through the sound for a soft, swirling movement.</GuidePart>
          <GuidePart title="When to use it">On electric piano, guitar, pads or drum loops when you want gentle movement.</GuidePart>
          <GuidePart title="How to use it">Set Rate and Depth. More stages give a deeper swirl. Feedback sharpens it. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="tremolo" title="Tremolo" description="Pulsing volume">
          <GuidePart title="What it does">Moves the volume up and down in a steady pattern.</GuidePart>
          <GuidePart title="When to use it">For vintage guitar and keys, pulsing pads, or a rhythmic chop.</GuidePart>
          <GuidePart title="How to use it">Pick a Waveform and set Rate and Depth. Turn on Sync to follow the tempo.</GuidePart>
        </DeviceRow>
        <DeviceRow id="autopan" title="Auto Pan" description="Sound that moves left and right">
          <GuidePart title="What it does">Moves the sound from left to right and back in a steady pattern.</GuidePart>
          <GuidePart title="When to use it">To give a centred sound motion, or make a pad or hi-hat drift from side to side.</GuidePart>
          <GuidePart title="How to use it">Pick a Waveform and set Rate and Depth. Turn on Sync to follow the tempo.</GuidePart>
        </DeviceRow>
        <DeviceRow id="ensemble" title="Ensemble" description="Lush, wide string-machine sound">
          <GuidePart title="What it does">Blends several slowly moving copies of the sound for a lush, string-machine sound.</GuidePart>
          <GuidePart title="When to use it">To widen pads, strings, organs and synth chords.</GuidePart>
          <GuidePart title="How to use it">Rate and Depth set the movement and Spread sets the width. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="delay" title="Delay" description="Echoes with ping pong">
          <GuidePart title="What it does">Repeats the sound after a set time, with separate settings for left and right.</GuidePart>
          <GuidePart title="When to use it">For echoes that follow the tempo, slapback on vocals, or repeats that fill the gaps between notes.</GuidePart>
          <GuidePart title="How to use it">Choose Sync for note lengths or Time for milliseconds. Feedback sets how many repeats you hear. Ping Pong bounces them between sides. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="reverb" title="Reverb" description="Rooms, halls and long tails">
          <GuidePart title="What it does">Places a sound in a space, from a small room to a long hall.</GuidePart>
          <GuidePart title="When to use it">To add depth, glue parts together, or build ambient washes. Put it on a return track to share one space across many sounds.</GuidePart>
          <GuidePart title="How to use it">Set Predelay, Size and Decay. Freeze holds the tail. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="spectral" title="Spectral" description="Freeze, smear and clean up sound">
          <GuidePart title="What it does">Works on a sound one frequency at a time. It has six modes: Freeze, Gate, Morph, Shift/Blur, HPSS and Noise Reduce.</GuidePart>
          <GuidePart title="When to use it">To hold a moment as a drone, smear a sound, split tonal sounds from drums, or remove steady noise.</GuidePart>
          <GuidePart title="How to use it">Pick a Mode, then use the controls it shows. In Noise Reduce, press Learn on a noise sample first.</GuidePart>
        </DeviceRow>
        <DeviceRow id="spectrum" title="Spectrum" description="See the frequencies in your sound">
          <GuidePart title="What it does">Shows which frequencies are in the sound. It does not change the sound.</GuidePart>
          <GuidePart title="When to use it">To find a resonance, check an EQ move, or see whether the low end is clean.</GuidePart>
          <GuidePart title="How to use it">Choose Spectrum, Spectrogram or Both. It moves once audio plays through it in a project.</GuidePart>
        </DeviceRow>
      </div>
    </section>
  )
}
