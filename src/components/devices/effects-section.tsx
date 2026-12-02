import DeviceRow, { GuidePart } from '~/components/devices/device-row'

export default function EffectsSection() {
  return (
    <section class="mx-auto max-w-6xl" aria-labelledby="effects-heading">
      <h2 id="effects-heading" class="mb-4 text-2xl font-semibold">Effects</h2>
      <div class="space-y-3">
        <DeviceRow id="utility" title="Utility" description="Gain, pan, stereo width, phase and mono tools">
          <GuidePart title="What it does">Changes level, balance, stereo width and phase without colouring the sound. It can also fold the low end to mono or mute the signal.</GuidePart>
          <GuidePart title="When to use it">Put it before or after other devices to trim a level, narrow a wide sound, flip the phase of one channel when two microphones fight, or keep the bass in the centre.</GuidePart>
          <GuidePart title="How to use it">Set Gain and Balance on the right. Width is 100% as played, 0% is mono and anything above widens. Turn on Mid/Side to balance the centre against the sides instead. Bass Mono keeps everything below its frequency in mono.</GuidePart>
        </DeviceRow>
        <DeviceRow id="eq" title="EQ Eight" description="Parametric EQ with eight bands per curve">
          <GuidePart title="What it does">Turns frequencies up or down with eight parametric bands per curve. Each band can be a shelf, a bell, a filter or a notch.</GuidePart>
          <GuidePart title="When to use it">To change the tone of a sound: cut the rumble from a vocal, make room for the kick by dipping the bass elsewhere, or add air to a bright part.</GuidePart>
          <GuidePart title="How to use it">Click a band number to turn it on or off, then set Freq, Gain and Q for the selected band, or drag its point on the graph. Stereo mode uses one curve. In L/R or M/S mode a second curve appears, and Edit switches between A and B. Adapt Q widens or narrows a band as you boost or cut. Scale scales every band gain at once.</GuidePart>
        </DeviceRow>
        <DeviceRow id="autofilter" title="Auto Filter" description="Filter moved by an LFO and by the input level">
          <GuidePart title="What it does">A resonant filter whose cutoff moves by itself, driven by an LFO, by how loud the sound is, or both.</GuidePart>
          <GuidePart title="When to use it">For classic filter sweeps, wobbling basses, or pads and drums where the tone should open up when the player hits harder.</GuidePart>
          <GuidePart title="How to use it">Choose a filter type and a 12 or 24 dB slope, then set Freq and Res. LFO Amt sets how far the LFO moves the cutoff, Rate sets the speed (or Sync locks it to the tempo) and Phase or Spin makes the left and right sides move apart. Env Amt makes the cutoff follow the input level, shaped by Attack and Release. Drive adds grit.</GuidePart>
        </DeviceRow>
        <DeviceRow id="gate" title="Gate" description="Gate and expander with sidechain">
          <GuidePart title="What it does">Lets sound through only when it is louder than a set level, and turns quieter sound down.</GuidePart>
          <GuidePart title="When to use it">To remove noise between notes, cut the tail of a reverb or delay, or shorten the natural decay of a drum.</GuidePart>
          <GuidePart title="How to use it">Set Thresh just above the noise. Return gives the gate a lower closing level so it does not flutter. Attack, Hold and Release shape how it opens and closes, and Floor sets how far it turns the sound down. Choose Expand for a softer effect than a full gate. Open Sidechain to trigger from another track, and use the filter to listen to only part of the spectrum.</GuidePart>
        </DeviceRow>
        <DeviceRow id="compressor" title="Compressor" description="Compressor and expander with sidechain">
          <GuidePart title="What it does">Turns down the parts of a sound that are louder than a set level, so the loud and quiet parts sit closer together.</GuidePart>
          <GuidePart title="When to use it">To make a bass or vocal steadier, add punch to drums, or make a sound sit firmly in the mix.</GuidePart>
          <GuidePart title="How to use it">Lower Thresh until the GR meter shows the reduction you want. Ratio sets how strongly the loud parts are turned down, Attack and Release set how fast, and Knee softens the start of compression. Makeup (or Auto Makeup) restores the lost level. Choose Peak or RMS detection, or switch to Expand to lift the dynamics back up. Sidechain lets another track trigger the compressor.</GuidePart>
        </DeviceRow>
        <DeviceRow id="saturator" title="Saturator" description="Waveshaping saturation and distortion">
          <GuidePart title="What it does">Bends the signal through a shaping curve to add warmth, bite or full distortion.</GuidePart>
          <GuidePart title="When to use it">To add dirt, punch or warmth to drums, bass or a whole mix that sounds too clean.</GuidePart>
          <GuidePart title="How to use it">Pick a Curve: Soft, Medium, Hard, Clip, Analog, Sine, Bass Shaper, Fold or Warp. Raise Drive for more colour, and lower Output to keep the level the same. Color shapes the tone of the distortion, Post Clip can clip what is left, and Dry/Wet blends in the original.</GuidePart>
        </DeviceRow>
        <DeviceRow id="limiter" title="Limiter" description="True-peak limiter with lookahead">
          <GuidePart title="What it does">Keeps the output from going over a ceiling, even between samples.</GuidePart>
          <GuidePart title="When to use it">At the end of the Main track to stop clipping, or on a single loud sound that must never pass a certain level.</GuidePart>
          <GuidePart title="How to use it">Set the Ceiling (it is measured in true peak, dBTP) and raise Gain to push the sound into it. Release sets how quickly the level comes back, or switch on Auto. Lookahead (1.5, 3 or 6 ms) sets how far ahead it looks for peaks. Watch the gain reduction meter to see how hard it works.</GuidePart>
        </DeviceRow>
        <DeviceRow id="lofi" title="LoFi" description="Bit and sample-rate reduction">
          <GuidePart title="What it does">Makes a sound rougher by lowering its sample rate and bit depth, like an old sampler or game console.</GuidePart>
          <GuidePart title="When to use it">For gritty drums, crunchy 8-bit sounds, and to roughen a clean part so it feels lived-in.</GuidePart>
          <GuidePart title="How to use it">Lower Rate for harsh aliasing, or Bits for a coarse, noisy sound. Jitter makes the rate unsteady. Pre and Post filters soften the result, Noise adds hiss, and Quantizer and Dither change the character of the bit reduction. Dry/Wet blends it with the clean sound.</GuidePart>
        </DeviceRow>
        <DeviceRow id="chorus" title="Chorus" description="Chorus, vibrato and vintage modes">
          <GuidePart title="What it does">Mixes the sound with slightly detuned, delayed copies so it gets wider and thicker.</GuidePart>
          <GuidePart title="When to use it">To thicken a synth, guitar or pad, add shimmer to a clean sound, or make a lead feel wider.</GuidePart>
          <GuidePart title="How to use it">Choose Chorus, Vibrato or Vintage. Rate sets the speed and Depth how far the pitch wobbles. Delay, Feedback, Phase and Width shape the sound. Safe Bass keeps the low end clean and centred. Dry/Wet sets how much chorus you hear.</GuidePart>
        </DeviceRow>
        <DeviceRow id="flanger" title="Flanger" description="Flanger and through-zero flanger">
          <GuidePart title="What it does">Adds a very short, moving delay that creates a sweeping, jet-like comb filter.</GuidePart>
          <GuidePart title="When to use it">For jet sweeps on drums, guitars or pads, or a metallic, resonant sound on a synth.</GuidePart>
          <GuidePart title="How to use it">Choose Flanger or Through-Zero. Rate sets the sweep speed, Depth the range, and Delay the starting point. Feedback makes it more ringing. Phase offsets the left and right sides. Safe Bass leaves the low end alone.</GuidePart>
        </DeviceRow>
        <DeviceRow id="phaser" title="Phaser" description="Phaser with 4 to 12 stages">
          <GuidePart title="What it does">Sweeps notches through the sound for a soft, swirling movement.</GuidePart>
          <GuidePart title="When to use it">On electric piano, guitar, pads or drum loops when you want gentle movement instead of a hard flanger sweep.</GuidePart>
          <GuidePart title="How to use it">Choose 4, 6, 8 or 12 stages (more stages mean more notches). Center sets where the sweep sits, Depth how wide it moves, and Rate how fast. Feedback sharpens the notches. Spread and Blend change how the notches are spaced and mixed. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="tremolo" title="Tremolo" description="Rhythmic volume modulation">
          <GuidePart title="What it does">Moves the volume up and down in a steady pattern.</GuidePart>
          <GuidePart title="When to use it">For vintage guitar and keys, pulsing pads, or a rhythmic chop that follows the tempo.</GuidePart>
          <GuidePart title="How to use it">Pick a Waveform and set Rate and Depth. Turn on Sync to lock the rate to the tempo. Shape changes the curve of the wave, Phase sets where it starts, and Invert flips it.</GuidePart>
        </DeviceRow>
        <DeviceRow id="autopan" title="Auto Pan" description="Rhythmic stereo panning">
          <GuidePart title="What it does">Moves the sound from left to right and back in a steady pattern.</GuidePart>
          <GuidePart title="When to use it">To give a mono or centred sound motion across the stereo field, or to make a pad or hi-hat drift from side to side.</GuidePart>
          <GuidePart title="How to use it">Pick a Waveform and set Rate and Depth. Turn on Sync to lock the movement to the tempo. Shape changes the curve, Phase sets how far apart left and right move, and Invert swaps the sides.</GuidePart>
        </DeviceRow>
        <DeviceRow id="ensemble" title="Ensemble" description="Multi-voice stereo ensemble">
          <GuidePart title="What it does">Blends several slowly moving copies of the sound across the stereo field for a lush, string-machine sound.</GuidePart>
          <GuidePart title="When to use it">To widen pads, strings, organs and synth chords into a big, smooth ensemble.</GuidePart>
          <GuidePart title="How to use it">Rate and Depth set the slow movement, Delay sets the base time, and Spread places the copies across the stereo field. Fast Depth adds a quicker wobble. Safe Bass keeps the low end centred, and Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="delay" title="Delay" description="Stereo echo with sync, filter and ping pong">
          <GuidePart title="What it does">Repeats the sound after a set time, with separate settings for the left and right sides.</GuidePart>
          <GuidePart title="When to use it">For echoes that follow the tempo, slapback on vocals, or rhythmic repeats that fill the gaps between notes.</GuidePart>
          <GuidePart title="How to use it">For each side, choose Sync to use note lengths (1/32 to 1/1) or Time for milliseconds. Link makes both sides match. Feedback sets how many repeats you hear, and Freeze holds them. The Filter shapes the repeats, Ping Pong bounces them between sides, and Repitch, Fade and Jump choose what happens when you change the time. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="reverb" title="Reverb" description="Reverb with early reflections and diffusion">
          <GuidePart title="What it does">Places a sound in a space, from a small room to a long hall or a huge, washed-out tail.</GuidePart>
          <GuidePart title="When to use it">To add depth to vocals and instruments, glue parts together in one space, or build ambient washes. Use it on a return track to share one space across many sounds.</GuidePart>
          <GuidePart title="How to use it">Set Predelay, Size and Decay for the space. The Input Filter removes lows and highs before the reverb. Early Reflections, the Diffusion Network and Chorus shape the character, while Stereo and Density widen and thicken it. Freeze holds the tail. Dry/Wet sets the amount.</GuidePart>
        </DeviceRow>
        <DeviceRow id="spectral" title="Spectral" description="Frequency-domain processing in six modes">
          <GuidePart title="What it does">Works on the sound one frequency at a time instead of the whole signal, with six modes: Freeze, Gate, Morph, Shift/Blur, HPSS and Noise Reduce.</GuidePart>
          <GuidePart title="When to use it">For sound design and repair: hold a single moment as a drone, smear a sound, shift its pitch content, separate tonal sounds from drums, or remove steady noise.</GuidePart>
          <GuidePart title="How to use it">Pick a Mode, then use the controls it shows. Freeze holds the current sound. Gate turns down quiet frequencies. Morph blends in another track chosen as the Sidechain Source. Shift/Blur moves and smears frequencies. HPSS balances tonal against percussive parts. Noise Reduce learns a noise sample with Learn, then removes it. Larger FFT Size sounds smoother but adds delay.</GuidePart>
        </DeviceRow>
        <DeviceRow id="spectrum" title="Spectrum" description="Spectrum and spectrogram analyzer">
          <GuidePart title="What it does">Shows which frequencies are in the sound, as a live curve, a scrolling spectrogram or both. It does not change the sound.</GuidePart>
          <GuidePart title="When to use it">To find a resonance, check what an EQ move is doing, or see whether the low end is clean, while you listen.</GuidePart>
          <GuidePart title="How to use it">Choose Spectrum, Spectrogram or Both. Block sets how much audio is analysed at once (more is more precise). Channel picks left, right or both, and Max holds the highest peaks on screen. The curve moves once audio plays through it in a project.</GuidePart>
        </DeviceRow>
      </div>
    </section>
  )
}
