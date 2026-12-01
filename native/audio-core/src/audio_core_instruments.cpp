#include "audio_core_internal.h"
#include "dsp/numeric_safety.h"

namespace daw::audio_core_internal {

void release_instrument_state(InstrumentNodeState &instrument) {
  for (InstrumentVoice &voice : instrument.voices) {
    if (!voice.active) continue;
    voice.held = false;
    voice.references = 0;
    voice.released = true;
  }
  for (SampleVoice &voice : instrument.sample_voices) {
    if (voice.active) voice.released = true;
  }
  instrument.grains = {};
  instrument.granular_voices = {};
  instrument.granular_next_note_age = 1;
  instrument.sustain = false;
  instrument.performance = {};
  instrument.mod_wheel = 0.0F;
}

void clear_instrument_state(InstrumentNodeState &instrument) {
  instrument.voices = {};
  instrument.dying_voices = {};
  instrument.sample_voices = {};
  instrument.dying_sample_voices = {};
  instrument.grains = {};
  instrument.granular_voices = {};
  instrument.granular_next_note_age = 1;
  instrument.granular_frozen_position = -1.0F;
  instrument.granular_random_state = instrument.granular.seed == 0 ? 1 : instrument.granular.seed;
  instrument.expression = 1.0F;
  instrument.performance = {};
  instrument.mod_wheel = 0.0F;
  instrument.sustain = false;
  instrument.next_age = 1;
}
}  // namespace daw::audio_core_internal

namespace {

float next_granular_random(InstrumentNodeState &instrument) {
  instrument.granular_random_state = instrument.granular_random_state * 1664525U + 1013904223U;
  return static_cast<float>(instrument.granular_random_state) / 4294967296.0F;
}

float midi_frequency(uint32_t note) {
  return 440.0F * std::pow(2.0F, (static_cast<float>(note) - 69.0F) / 12.0F);
}

float next_noise(InstrumentVoice &voice) {
  uint32_t value = voice.noise_state;
  value ^= value << 13U;
  value ^= value >> 17U;
  value ^= value << 5U;
  voice.noise_state = value == 0 ? 0xA341316CU : value;
  return static_cast<float>(voice.noise_state) / 2147483647.5F - 1.0F;
}

// A stage takes its knob time. Attack is at least 1 ms (the Web Audio path clamps the
// same way); decay and release are at least one frame.
struct EnvelopeFrames {
  float attack;
  float decay;
  float release;
  float sustain_follow;
};

// A held note follows a moved Sustain knob with a 2 ms pole: no step, and settled
// (under 1% of a 0.5 move) within 20 ms, which the 5 ms parameter slew alone is not.
constexpr float kSustainFollowSeconds = 0.002F;

EnvelopeFrames envelope_frames(float attack_ms, float decay_ms, float release_ms, uint32_t sample_rate_hz) {
  const float rate = static_cast<float>(sample_rate_hz);
  const auto frames = [rate](float ms) { return std::fmax(1.0F, ms * rate / 1000.0F); };
  return {frames(std::fmax(1.0F, attack_ms)), frames(decay_ms), frames(release_ms), 1.0F / frames(kSustainFollowSeconds * 1000.0F)};
}

// Attack climbs to 1, decay falls from 1 to the sustain level, and from then on the
// level follows the sustain, so a moved knob is heard on a held note. Release falls
// from the level at note-off (`release_from`) to 0. A note-on on a releasing voice
// attacks again from where the level is.
float envelope_step(
  float level, uint32_t *stage, float *release_from, bool released, const EnvelopeFrames &frames, float sustain) {
  if (released) {
    if (*stage != 3) {
      *stage = 3;
      *release_from = level;
    }
    return std::fmax(0.0F, level - *release_from / frames.release);
  }
  if (*stage == 3) *stage = 0;
  if (*stage == 0) {
    level += 1.0F / frames.attack;
    if (level < 1.0F) return level;
    *stage = 1;
    return 1.0F;
  }
  if (*stage == 1) {
    level -= (1.0F - sustain) / frames.decay;
    if (level <= sustain) *stage = 2;
  }
  if (*stage != 2) return level;
  const float delta = sustain - level;
  return std::fabs(delta) < 1e-5F ? sustain : level + delta * frames.sustain_follow;
}

// Quietest released voice, then the oldest released, then the oldest held, among the active voices (null when none is).
template <typename Voice>
Voice *steal_victim(std::array<Voice, kMaximumInstrumentVoices> &voices, uint32_t capacity) {
  const auto gives_way_to = [](const Voice &candidate, const Voice &current) {
    if (candidate.released != current.released) return candidate.released;
    if (candidate.released && candidate.amp_level != current.amp_level) return candidate.amp_level < current.amp_level;
    return candidate.age < current.age;
  };
  Voice *victim = nullptr;
  for (uint32_t index = 0; index < capacity; ++index) {
    if (voices[index].active && (victim == nullptr || gives_way_to(voices[index], *victim))) victim = &voices[index];
  }
  return victim;
}

// The voice a new note takes the slot of keeps sounding in the dying pool and fades
// out there, so the slot never jumps. A full pool gives up its quietest voice.
template <typename Voice>
void fade_out_voice(std::array<Voice, kMaximumDyingVoices> &dying, const Voice &voice) {
  Voice *slot = &dying[0];
  for (Voice &candidate : dying) {
    if (!candidate.active) {
      slot = &candidate;
      break;
    }
    if (candidate.fade_gain < slot->fade_gain) slot = &candidate;
  }
  *slot = voice;
}

const PanGains &equal_power_pan(PanGains &cached, float pan) {
  if (cached.pan != pan) {
    const float angle = (pan + 1.0F) * 0.7853981633974483096F;
    cached = {pan, std::cos(angle) * 1.4142135623730950488F, std::sin(angle) * 1.4142135623730950488F};
  }
  return cached;
}

// The filter reads its modulation sources and redesigns this often: 16 samples is 0.33 ms at 48 kHz, well inside the 5 ms parameter slew.
constexpr uint32_t kFilterControlInterval = 16;
// A sampler voice's low-pass at or above this with a Q at or under the flat one (Butterworth, a little over), and nothing moving its cutoff,
// passes the audible band untouched, so the voice skips it. A higher Q peaks at the cutoff and is heard.
constexpr float kFlatFilterCutoffHz = 18000.0F;
constexpr float kFlatFilterMaxQ = 0.71F;

dsp::SvfMode synth_filter_mode(uint32_t mode) {
  return mode == DAW_AUDIO_SYNTH_FILTER_MODE_HIGHPASS ? dsp::SvfMode::HighPass
    : mode == DAW_AUDIO_SYNTH_FILTER_MODE_BANDPASS ? dsp::SvfMode::BandPass
    : mode == DAW_AUDIO_SYNTH_FILTER_MODE_NOTCH ? dsp::SvfMode::Notch
    : dsp::SvfMode::LowPass;
}

uint32_t mix_bits(uint32_t value) {
  value ^= value >> 16U;
  value *= 0x7FEB352DU;
  value ^= value >> 15U;
  value *= 0x846CA68BU;
  return value ^ (value >> 16U);
}

// A step of a xorshift generator, as a number in [-1, 1).
float next_unit(uint32_t &state) {
  state ^= state << 13U;
  state ^= state >> 17U;
  state ^= state << 5U;
  return static_cast<float>(state) / 2147483648.0F - 1.0F;
}

// Where voice `index` of `count` sits between the two ends of its group, -1 to 1.
float group_position(uint32_t index, uint32_t count) {
  return count < 2 ? 0.0F : 2.0F * static_cast<float>(index) / static_cast<float>(count - 1) - 1.0F;
}

// A note takes this many of the instrument's voices; a capacity under it gives the note what there is.
uint32_t voices_per_note(uint32_t mode, uint32_t capacity) {
  return std::min(capacity, mode == DAW_AUDIO_SYNTH_VOICE_MODE_POLY ? 1U : mode == DAW_AUDIO_SYNTH_VOICE_MODE_STEREO ? 2U : 4U);
}

constexpr float kUnisonOuterCents = 50.0F;
// The three extra voices of a Mono note sit a few cents off the first, so Thickness thickens instead of just adding level.
constexpr std::array<float, 4> kMonoVoiceCents{0.0F, -8.0F, 8.0F, 0.0F};
constexpr float kDriftCutoffOctaves = 0.25F;
// A walk that leaks 1/4500 of its value and takes a kick of up to 0.013 every 16 frames (at 48 kHz: a memory of 1.5 s, a spread near 0.35).
constexpr float kDriftLeak = 1.0F / 4500.0F;
constexpr float kDriftKick = 0.013F;

InstrumentVoice new_synth_voice(
  const InstrumentNodeState &instrument, uint64_t age, const daw_audio_instrument_event &event, uint32_t sub_index, uint32_t sub_count) {
  uint32_t seed = instrument.synth.seed ^ static_cast<uint32_t>(event.note_id) ^ (event.note * 0x9E3779B1U) ^ (sub_index * 0x85EBCA6BU);
  if (seed == 0) seed = 0xA341316CU;
  InstrumentVoice voice{.note_id = event.note_id, .channel = event.channel, .note = event.note, .velocity = event.value, .references = 1,
    .age = age, .noise_state = seed, .frequency = midi_frequency(event.note), .held = true, .active = true, .released = false};
  if (instrument.synth.lfo_free_running != 0) voice.lfo = instrument.lfo_clock;
  voice.mode = instrument.synth.voice_mode;
  voice.sub_index = sub_index;
  voice.sub_count = sub_count;
  voice.drift_state = mix_bits(seed ^ 0xD1F7C0DEU) | 1U;
  voice.drift_pitch = 0.7F * next_unit(voice.drift_state);
  voice.drift_cutoff = 0.7F * next_unit(voice.drift_state);
  if (instrument.synth.free_running != 0) {
    for (uint32_t index = 0; index < 2; ++index) {
      voice.oscillators[index].setPhase(static_cast<double>(mix_bits(seed + index + 1U)) / 4294967296.0);
    }
  }
  return voice;
}

// The frequency ratio of the bend a voice follows: the instrument's, plus its note's with Note PB on, kept inside a full bend.
float voice_bend_scale(const InstrumentNodeState &instrument, const InstrumentVoice &voice, const daw_audio_synth_state &synth) {
  const float bend = std::fmax(-1.0F, std::fmin(1.0F, instrument.performance.bend + (synth.note_pitch_bend != 0 ? voice.performance.bend : 0.0F)));
  return bend == 0.0F || synth.pitch_bend_range == 0.0F ? 1.0F : std::exp2(bend * synth.pitch_bend_range / 12.0F);
}

// What a voice's place in its group and Drift make of it, read every control interval: a scale on the pitch, a gain and a pan.
void update_voice_controls(const InstrumentNodeState &instrument, InstrumentVoice &voice, const daw_audio_synth_state &synth) {
  voice.bend_scale = voice_bend_scale(instrument, voice, synth);
  const float position = group_position(voice.sub_index, voice.sub_count);
  float cents = 0.0F;
  float gain = 1.0F;
  float pan = 0.0F;
  if (voice.mode == DAW_AUDIO_SYNTH_VOICE_MODE_UNISON) {
    cents = position * kUnisonOuterCents * synth.strength;
    gain = 1.0F / std::sqrt(static_cast<float>(voice.sub_count));
  } else if (voice.mode == DAW_AUDIO_SYNTH_VOICE_MODE_STEREO) {
    pan = position * synth.spread;
    gain = 1.0F / std::sqrt(static_cast<float>(voice.sub_count));
  } else if (voice.mode == DAW_AUDIO_SYNTH_VOICE_MODE_MONO) {
    cents = kMonoVoiceCents[voice.sub_index];
    const float extra = static_cast<float>(voice.sub_count - 1);
    gain = (voice.sub_index == 0 ? 1.0F : synth.thickness) / std::sqrt(1.0F + extra * synth.thickness * synth.thickness);
  }
  const auto walk = [&voice](float value) {
    return std::fmax(-1.0F, std::fmin(1.0F, value - value * kDriftLeak + next_unit(voice.drift_state) * kDriftKick));
  };
  voice.drift_pitch = walk(voice.drift_pitch);
  voice.drift_cutoff = walk(voice.drift_cutoff);
  cents += synth.drift * DAW_AUDIO_SYNTH_DRIFT_MAX_CENTS * voice.drift_pitch;
  voice.pitch_scale = cents == 0.0F ? 1.0F : std::exp2(cents / 1200.0F);
  voice.sub_gain = gain;
  voice.sub_pan = pan;
}

constexpr uint32_t kModDestinations = DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME + 1;
using ModSums = std::array<float, kModDestinations>;
constexpr ModSums kNoModulation{};

float mod_source_value(const InstrumentNodeState &instrument, const InstrumentVoice &voice, uint32_t source, float lfo) {
  switch (source) {
    case DAW_AUDIO_SYNTH_MOD_SOURCE_LFO: return lfo;
    case DAW_AUDIO_SYNTH_MOD_SOURCE_KEY: return std::fmax(-1.0F, std::fmin(1.0F, (static_cast<float>(voice.note) - 60.0F) / 60.0F));
    case DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY: return voice.velocity;
    case DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL: return instrument.mod_wheel;
    case DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE: return std::fmin(1.0F, instrument.performance.pressure + voice.performance.pressure);
    case DAW_AUDIO_SYNTH_MOD_SOURCE_SLIDE: return std::fmin(1.0F, instrument.performance.slide + voice.performance.slide);
    default: return voice.filter_level;
  }
}

// The matrix for one voice: each slot adds source x amount to its destination (slots that name one destination sum).
ModSums modulation_sums(const InstrumentNodeState &instrument, const InstrumentVoice &voice, const daw_audio_synth_state &synth, float lfo) {
  ModSums sums{};
  for (uint32_t slot = 0; slot < 3; ++slot) {
    if (synth.mod_destination[slot] != DAW_AUDIO_SYNTH_MOD_DESTINATION_NONE) {
      sums[synth.mod_destination[slot]] += synth.mod_amount[slot] * mod_source_value(instrument, voice, synth.mod_source[slot], lfo);
    }
  }
  return sums;
}

// A knob's value moved by the matrix, kept inside the knob's range.
float modulated(float value, float offset, float limit = 1.0F) {
  return offset == 0.0F ? value : std::fmax(0.0F, std::fmin(limit, value + offset));
}

// The wire's LFO waveforms in the order of dsp/lfo.h.
constexpr std::array<uint32_t, 7> kLfoShapes{0, 4, 3, 1, 2, 5, 6};

// The pitch of a voice follows a new note without a new envelope; with a glide time it slides there in a straight line of cents.
void retarget_voice(InstrumentVoice &voice, const daw_audio_instrument_event &event, float glide_ms) {
  const float pitch_octaves = (static_cast<float>(voice.note) - static_cast<float>(event.note)) / 12.0F
    + voice.glide_start * (1.0F - voice.glide_progress);
  voice.note_id = event.note_id;
  voice.channel = event.channel;
  voice.note = event.note;
  voice.frequency = midi_frequency(event.note);
  voice.references = 1;
  voice.performance = {};
  voice.glide_start = glide_ms > 0.0F ? pitch_octaves : 0.0F;
  voice.glide_progress = glide_ms > 0.0F ? 0.0F : 1.0F;
  voice.glide_ms = glide_ms;
}

// A kept instrument's targets move at once; `applied` follows them. One pole per
// value, so a value reverses without overshoot, a burst of events ends where the
// last one says, and a value within 1e-4 of its target lands on it (nothing decays
// into subnormals). The time constant is the shortest the drag witnesses accept: at
// 2 ms a two-semitone step still changes a cycle's period by 3.5%, at 5 ms by less
// than 2.5%.
constexpr float kInstrumentSlewSeconds = 0.005F;
constexpr float kSampleEndFadeFrames = 64.0F;
}  // namespace

namespace daw::audio_core_internal {

void advance_applied(const Core &core, InstrumentNodeState &instrument, uint32_t kind) {
  const float rate = 1.0F / std::fmax(1.0F, static_cast<float>(core.config.sample_rate_hz) * kInstrumentSlewSeconds);
  const auto slew = [rate](float &applied, float target) {
    const float delta = target - applied;
    applied = std::fabs(delta) <= 1e-4F * std::fmax(1.0F, std::fabs(target)) ? target : applied + delta * rate;
  };
  if (kind == DAW_AUDIO_INSTRUMENT_KIND_SYNTH) {
    visit_synth(instrument.applied.synth, instrument.synth, slew);
  } else if (kind == DAW_AUDIO_INSTRUMENT_KIND_GRANULAR) {
    visit_granular(instrument.applied.granular, instrument.granular, slew);
  } else {
    visit_sampler(instrument.applied.sampler, instrument.sampler, slew);
    for (uint32_t index = 0; index < instrument.sampler.zone_count; ++index) {
      visit_zone(instrument.applied.zones[index], instrument.zones[index], slew);
    }
    slew(instrument.applied_output.gain, instrument.output.gain);
    slew(instrument.applied_output.pan, instrument.output.pan);
  }
}

namespace {

// One automatable value of an instrument: its target id, the range its state validator accepts, and the target field a set writes.
struct InstrumentParameter {
  uint32_t target;
  float minimum;
  float maximum;
  float *(*field)(InstrumentNodeState &);
};

template <float daw_audio_synth_state::*Member>
float *synth_field(InstrumentNodeState &instrument) { return &(instrument.synth.*Member); }
template <float daw_audio_sampler_state::*Member>
float *sampler_field(InstrumentNodeState &instrument) { return &(instrument.sampler.*Member); }
template <float daw_audio_granular_state::*Member>
float *granular_field(InstrumentNodeState &instrument) { return &(instrument.granular.*Member); }
template <uint32_t Oscillator>
float *oscillator_level(InstrumentNodeState &instrument) { return &instrument.synth.oscillators[Oscillator].level; }
template <uint32_t Oscillator>
float *oscillator_detune(InstrumentNodeState &instrument) { return &instrument.synth.oscillators[Oscillator].detune_cents; }

constexpr std::array kSynthParameters{
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, 0.0F, 1.5F, synth_field<&daw_audio_synth_state::output_gain>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_PAN, -1.0F, 1.0F, synth_field<&daw_audio_synth_state::output_pan>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_CUTOFF_HZ, 20.0F, 20000.0F, synth_field<&daw_audio_synth_state::filter_cutoff_hz>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_RESONANCE, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::filter_resonance>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_AMP_ATTACK_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::amp_attack_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_AMP_DECAY_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::amp_decay_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_AMP_SUSTAIN, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::amp_sustain>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_AMP_RELEASE_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::amp_release_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OSC1_LEVEL, 0.0F, 1.0F, oscillator_level<0>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OSC1_DETUNE_CENTS, -100.0F, 100.0F, oscillator_detune<0>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OSC2_LEVEL, 0.0F, 1.0F, oscillator_level<1>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_OSC2_DETUNE_CENTS, -100.0F, 100.0F, oscillator_detune<1>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_NOISE_LEVEL, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::noise_level>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_ENVELOPE_AMOUNT_OCTAVES, -6.0F, 6.0F, synth_field<&daw_audio_synth_state::filter_envelope_amount_octaves>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_ATTACK_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::filter_attack_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_DECAY_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::filter_decay_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_SUSTAIN, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::filter_sustain>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_FILTER_RELEASE_MS, 0.0F, 60000.0F, synth_field<&daw_audio_synth_state::filter_release_ms>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_LFO_RATE_HZ, 0.01F, 100.0F, synth_field<&daw_audio_synth_state::lfo_rate_hz>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_LFO_PITCH_CENTS, -1200.0F, 1200.0F, synth_field<&daw_audio_synth_state::lfo_pitch_cents>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_LFO_FILTER_OCTAVES, -6.0F, 6.0F, synth_field<&daw_audio_synth_state::lfo_filter_octaves>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_LFO_AMPLITUDE, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::lfo_amplitude>},
  InstrumentParameter{DAW_AUDIO_SYNTH_PARAMETER_LFO_PAN, 0.0F, 1.0F, synth_field<&daw_audio_synth_state::lfo_pan>},
};

constexpr std::array kSamplerParameters{
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN, 0.0F, 4.0F,
    [](InstrumentNodeState &instrument) { return &instrument.output.gain; }},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_PAN, -1.0F, 1.0F,
    [](InstrumentNodeState &instrument) { return &instrument.output.pan; }},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_AMP_ATTACK_MS, 0.0F, 60000.0F, sampler_field<&daw_audio_sampler_state::amp_attack_ms>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_AMP_DECAY_MS, 0.0F, 60000.0F, sampler_field<&daw_audio_sampler_state::amp_decay_ms>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_AMP_SUSTAIN, 0.0F, 1.0F, sampler_field<&daw_audio_sampler_state::amp_sustain>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_AMP_RELEASE_MS, 0.0F, 60000.0F, sampler_field<&daw_audio_sampler_state::amp_release_ms>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_FILTER_CUTOFF_HZ, 20.0F, 20000.0F, sampler_field<&daw_audio_sampler_state::filter_cutoff_hz>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_FILTER_RESONANCE, 0.0001F, 30.0F, sampler_field<&daw_audio_sampler_state::filter_resonance>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_FILTER_ENVELOPE_AMOUNT, -1.0F, 1.0F, sampler_field<&daw_audio_sampler_state::filter_envelope_amount>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_LFO_RATE_HZ, 0.01F, 100.0F, sampler_field<&daw_audio_sampler_state::lfo_rate_hz>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_LFO_PITCH_CENTS, -2400.0F, 2400.0F, sampler_field<&daw_audio_sampler_state::lfo_pitch_cents>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_LFO_FILTER_HZ, -20000.0F, 20000.0F, sampler_field<&daw_audio_sampler_state::lfo_filter_hz>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_LFO_AMPLITUDE, 0.0F, 1.0F, sampler_field<&daw_audio_sampler_state::lfo_amplitude>},
  InstrumentParameter{DAW_AUDIO_SAMPLER_PARAMETER_LFO_PAN, 0.0F, 1.0F, sampler_field<&daw_audio_sampler_state::lfo_pan>},
};

constexpr std::array kGranularParameters{
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_GRAIN_SIZE_MS, 5.0F, 1000.0F, granular_field<&daw_audio_granular_state::grain_size_ms>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_DENSITY_HZ, 0.25F, 200.0F, granular_field<&daw_audio_granular_state::density_hz>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_POSITION, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::position>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_SPRAY, 0.0F, 2.0F, granular_field<&daw_audio_granular_state::spray>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_PITCH_SEMITONES, -48.0F, 48.0F, granular_field<&daw_audio_granular_state::pitch_semitones>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_REVERSE_PROBABILITY, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::reverse_probability>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_STEREO_SPREAD, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::stereo_spread>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, -60.0F, 12.0F, granular_field<&daw_audio_granular_state::volume_db>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_AMP_ATTACK_MS, 0.0F, 60000.0F, granular_field<&daw_audio_granular_state::amp_attack_ms>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_AMP_DECAY_MS, 0.0F, 60000.0F, granular_field<&daw_audio_granular_state::amp_decay_ms>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_AMP_SUSTAIN, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::amp_sustain>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_AMP_RELEASE_MS, 0.0F, 60000.0F, granular_field<&daw_audio_granular_state::amp_release_ms>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_KEY_FOLLOW, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::key_follow>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_VELOCITY_TO_VOLUME, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::velocity_to_volume>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_JITTER, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::jitter>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_SCAN_SPEED, 0.0F, 4.0F, granular_field<&daw_audio_granular_state::scan_speed>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_SCAN_DISTANCE, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::scan_distance>},
  InstrumentParameter{DAW_AUDIO_GRANULAR_PARAMETER_SHAPE, 0.0F, 1.0F, granular_field<&daw_audio_granular_state::shape>},
};

template <typename Table>
const InstrumentParameter *find_parameter(const Table &table, uint32_t target) {
  for (const InstrumentParameter &parameter : table) {
    if (parameter.target == target) return &parameter;
  }
  return nullptr;
}

const InstrumentParameter *find_instrument_parameter(uint32_t kind, uint32_t target) {
  switch (kind) {
    case DAW_AUDIO_INSTRUMENT_KIND_SYNTH: return find_parameter(kSynthParameters, target);
    case DAW_AUDIO_INSTRUMENT_KIND_SAMPLER: return find_parameter(kSamplerParameters, target);
    case DAW_AUDIO_INSTRUMENT_KIND_GRANULAR: return find_parameter(kGranularParameters, target);
    default: return nullptr;
  }
}

}  // namespace

bool known_instrument_parameter(uint32_t kind, uint32_t target) {
  return find_instrument_parameter(kind, target) != nullptr;
}

bool instrument_parameter_accepts(uint32_t kind, uint32_t target, float value) {
  const InstrumentParameter *parameter = find_instrument_parameter(kind, target);
  return parameter != nullptr && std::isfinite(value) && value >= parameter->minimum && value <= parameter->maximum;
}

bool set_instrument_parameter(InstrumentNodeState &instrument, uint32_t kind, uint32_t target, float value) {
  const InstrumentParameter *parameter = find_instrument_parameter(kind, target);
  if (parameter == nullptr || !instrument_parameter_accepts(kind, target, value)) return false;
  *parameter->field(instrument) = value;
  return true;
}

void render_instrument_frame(
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  uint32_t sample_rate_hz,
  double tempo_bpm,
  float *left_output,
  float *right_output) {
  float left = 0.0F;
  float right = 0.0F;
  const daw_audio_synth_state &synth = instrument.applied.synth;
  const EnvelopeFrames amp_frames = envelope_frames(synth.amp_attack_ms, synth.amp_decay_ms, synth.amp_release_ms, sample_rate_hz);
  const EnvelopeFrames filter_frames = envelope_frames(synth.filter_attack_ms, synth.filter_decay_ms, synth.filter_release_ms, sample_rate_hz);
  const bool pitch_modulated = synth.lfo_enabled != 0 && synth.lfo_pitch_cents != 0.0F;
  const double seconds_per_frame = 1.0 / static_cast<double>(sample_rate_hz);
  const bool hi_quality = synth.hi_quality != 0;
  bool matrix_active = false;
  for (uint32_t slot = 0; slot < 3; ++slot) {
    matrix_active = matrix_active || (synth.mod_destination[slot] != DAW_AUDIO_SYNTH_MOD_DESTINATION_NONE && synth.mod_amount[slot] != 0.0F);
  }
  // The LFO runs at the Rate knob, or at its division of the tempo with Sync on; the clock is advanced by this many cycles a frame.
  const double lfo_cycles_per_frame = (synth.lfo_sync != 0 ? static_cast<double>(dsp::lfoSyncRateHz(synth.lfo_division, tempo_bpm)) : static_cast<double>(synth.lfo_rate_hz))
    * seconds_per_frame;
  if (synth.lfo_enabled != 0 && synth.lfo_free_running != 0) instrument.lfo_clock.advance(lfo_cycles_per_frame);
  const float velocity_floor = synth.velocity_floor;
  const float transpose_cents = synth.transpose_semitones * 100.0F;
  const float base_cents[2] = {synth.oscillators[0].detune_cents + transpose_cents, synth.oscillators[1].detune_cents + transpose_cents};
  const float detune_ratios[2] = {
    pitch_modulated ? 1.0F : std::pow(2.0F, base_cents[0] / 1200.0F),
    pitch_modulated ? 1.0F : std::pow(2.0F, base_cents[1] / 1200.0F)};
  const auto render_voice = [&](InstrumentVoice &voice) {
    voice.amp_level = envelope_step(voice.amp_level, &voice.amp_stage, &voice.amp_release_level, voice.released, amp_frames, instrument.synth.amp_sustain);
    voice.filter_level = envelope_step(voice.filter_level, &voice.filter_stage, &voice.filter_release_level, voice.released, filter_frames, instrument.synth.filter_sustain);
    if (voice.amp_level <= 0.0F && voice.released) {
      voice = {};
      return;
    }
    if (voice.control_countdown == 0) {
      voice.control_countdown = kFilterControlInterval;
      update_voice_controls(instrument, voice, synth);
    }
    --voice.control_countdown;
    double glide_scale = 1.0;
    if (voice.glide_progress < 1.0F) {
      voice.glide_progress = std::fmin(1.0F, voice.glide_progress + 1.0F / std::fmax(1.0F, voice.glide_ms * static_cast<float>(sample_rate_hz) / 1000.0F));
      glide_scale = std::exp2(static_cast<double>(voice.glide_start) * (1.0 - static_cast<double>(voice.glide_progress)));
    }
    const float lfo = synth.lfo_enabled == 0 ? 0.0F
      : std::fmax(-1.0F, std::fmin(1.0F, voice.lfo.shape(kLfoShapes[synth.lfo_waveform], 0.0)));
    ModSums computed;
    const ModSums &mod = matrix_active ? (computed = modulation_sums(instrument, voice, synth, lfo)) : kNoModulation;
    if (synth.lfo_enabled != 0) {
      const float rate_octaves = mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_LFO_RATE] * DAW_AUDIO_SYNTH_MOD_RATE_OCTAVES;
      voice.lfo.advance(rate_octaves == 0.0F ? lfo_cycles_per_frame : lfo_cycles_per_frame * std::exp2(static_cast<double>(rate_octaves)));
    }
    float sample = synth.noise_enabled != 0 ? next_noise(voice) * modulated(synth.noise_level, mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_NOISE_GAIN]) : 0.0F;
    // The voice's share of the phase increment, worked out once, off the chain each oscillator's pitch ratio waits on.
    const double voice_increment = static_cast<double>(voice.frequency) * static_cast<double>(voice.pitch_scale)
      * static_cast<double>(voice.bend_scale) * glide_scale * seconds_per_frame;
    for (uint32_t oscillator_index = 0; oscillator_index < 2; ++oscillator_index) {
      const daw_audio_synth_oscillator_state &oscillator = synth.oscillators[oscillator_index];
      if (oscillator.enabled == 0) continue;
      float ratio = pitch_modulated
        ? std::pow(2.0F, (base_cents[oscillator_index] + lfo * synth.lfo_pitch_cents) / 1200.0F)
        : detune_ratios[oscillator_index];
      if (oscillator_index == 1 && mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_DETUNE] != 0.0F) {
        ratio *= std::exp2(mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_DETUNE] * DAW_AUDIO_SYNTH_MOD_DETUNE_CENTS / 1200.0F);
      }
      const double increment = voice_increment * ratio;
      const float shape = oscillator_index == 0 ? modulated(synth.oscillator_shape[0], mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_SHAPE]) : synth.oscillator_shape[1];
      const float level = modulated(oscillator.level, mod[oscillator_index == 0 ? DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_GAIN : DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_GAIN]);
      sample += static_cast<float>(voice.oscillators[oscillator_index].next(
        static_cast<dsp::SynthWave>(oscillator.waveform), increment, shape, hi_quality)) * level;
    }
    float filtered = sample;
    if (synth.filter_enabled != 0) {
      // The modulation sources are read, and the filter redesigned, every kFilterControlInterval samples, not on every one.
      if (voice.filter_countdown == 0) {
        voice.filter_countdown = kFilterControlInterval;
        const float nyquist_share = static_cast<float>(sample_rate_hz) * 0.45F;
        const float cutoff = std::fmax(20.0F, std::fmin(nyquist_share, synth.filter_cutoff_hz
          * std::pow(2.0F, (static_cast<float>(voice.note) - 60.0F) / 12.0F * synth.filter_key_tracking
            + voice.filter_level * synth.filter_envelope_amount_octaves + lfo * synth.lfo_filter_octaves
            + voice.drift_cutoff * synth.drift * kDriftCutoffOctaves
            + mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY] * DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES)));
        // 20 Hz and below is off, so an off high-pass starts its climb from 20 Hz.
        const float highpass = mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_HP_FREQUENCY] == 0.0F ? synth.filter_highpass_hz
          : std::fmax(20.0F, synth.filter_highpass_hz) * std::exp2(mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_HP_FREQUENCY] * DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES);
        voice.filter.configure({
          .mode = synth_filter_mode(synth.filter_mode), .steep = synth.filter_slope == DAW_AUDIO_SYNTH_FILTER_SLOPE_24_DB,
          .cutoffHz = cutoff, .resonance = modulated(synth.filter_resonance, mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_RESONANCE]),
          .highpassHz = std::fmin(highpass, nyquist_share)},
          sample_rate_hz);
      }
      --voice.filter_countdown;
      filtered = voice.filter.process(sample);
    }
    // The amp LFO is a tremolo: the level swings between 1 and 1 - amount, never above the unmodulated level.
    const float amplitude = voice.amp_level * (velocity_floor + (1.0F - velocity_floor) * voice.velocity) * instrument.expression
      * modulated(synth.output_gain, mod[DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME] * 1.5F, 1.5F) * voice.fade_gain
      * (synth.lfo_enabled == 0 ? 1.0F : 1.0F - synth.lfo_amplitude * (0.5F + 0.5F * lfo)) * voice.sub_gain;
    const PanGains &pan = equal_power_pan(
      voice.pan_gains, std::fmax(-1.0F, std::fmin(1.0F, synth.output_pan + lfo * synth.lfo_pan + voice.sub_pan)));
    left += filtered * amplitude * pan.left;
    right += filtered * amplitude * pan.right;
  };
  for (uint32_t index = 0; index < descriptor.voice_capacity; ++index) {
    if (instrument.voices[index].active) render_voice(instrument.voices[index]);
  }
  const float fade_step = 1.0F / std::fmax(1.0F, static_cast<float>(sample_rate_hz) * kVoiceStealFadeMilliseconds / 1000.0F);
  for (InstrumentVoice &voice : instrument.dying_voices) {
    if (!voice.active) continue;
    voice.fade_gain -= fade_step;
    if (voice.fade_gain <= 0.0F) voice = {};
    else render_voice(voice);
  }
  *left_output = std::isfinite(left) ? left : 0.0F;
  *right_output = std::isfinite(right) ? right : 0.0F;
}
}  // namespace daw::audio_core_internal

namespace {

double sample_voice_increment(
  const Core &core, const AssetSlot &asset, uint32_t note, const daw_audio_sample_zone &zone) {
  const float cents = (static_cast<float>(note) - static_cast<float>(zone.root_note)) * 100.0F + zone.tune_cents;
  return std::pow(2.0, cents / 1200.0) * static_cast<double>(asset.sample_rate_hz) / core.config.sample_rate_hz;
}

// Re-derives what a voice took from its zone when the zone no longer says the same:
// a swapped asset or a tuning edit changes the step (the playhead stays where it
// is), and a start edit moves the playhead by the same distance as the start, so the
// note plays on from the same offset into the sample.
void follow_sample_zone(
  const Core &core, SampleVoice &voice, const daw_audio_sample_zone &zone, const AssetSlot &asset) {
  if (voice.asset != zone.asset || voice.root_note != zone.root_note || voice.tune_cents != zone.tune_cents) {
    voice.asset = zone.asset;
    voice.root_note = zone.root_note;
    voice.tune_cents = zone.tune_cents;
    voice.increment = sample_voice_increment(core, asset, voice.note, zone);
  }
  if (voice.start_frame != zone.start_frame) {
    if (!voice.reverse) voice.position += static_cast<double>(zone.start_frame) - static_cast<double>(voice.start_frame);
    voice.start_frame = zone.start_frame;
  }
}

// A voice ends: its slot is free, and the grains it started (its level has already taken them to zero) go with it.
void end_granular_voice(InstrumentNodeState &instrument, uint32_t index) {
  for (GranularGrain &grain : instrument.grains) {
    if (grain.active && grain.voice == index) grain = {};
  }
  instrument.granular_voices[index] = {};
}

// A head past either end of the source folds back from it and turns round, so a grain that crosses the end plays on through its whole
// window instead of stopping, and one that starts past it starts inside.
void fold_head(double &cursor, double &step, double last) {
  if (cursor >= 0.0 && cursor <= last) return;
  if (last <= 0.0) {
    cursor = 0.0;
    return;
  }
  const double turns = std::floor(cursor / last);
  const double within = cursor - turns * last;
  if (std::fmod(turns, 2.0) == 0.0) {
    cursor = within;
  } else {
    cursor = last - within;
    step = -step;
  }
}

// A head that reads faster than the source (a pitch up, or a source above the core's rate) folds the source content above half the
// output rate / step back below it. Up to a step of 7/6 the fold lands above 20 kHz, out of the audible band, and the Hermite reads on.
// Past it the head is band-limited first: a windowed sinc stretched by the step so its cutoff sits at half the output rate and nothing
// above it folds (it stretches up to four times, two octaves; past that the cutoff stays there). Taps off the source read the folded frame.
constexpr double kBandLimitedStep = 7.0 / 6.0;
// A kernel index is kept in 1/65536 of a table entry: a tap's entry and the weight between two entries come from integer shifts, and
// no float is converted to an integer per tap.
constexpr uint32_t kIndexBits = 16;

GranularBandLimit band_limit_of(const dsp::SincKernel &kernel, double step) {
  const double speed = std::fabs(step);
  if (speed <= kBandLimitedStep) return {};
  const float stretch = static_cast<float>(std::min(speed, static_cast<double>(dsp::kSincMaxStretch)));
  const float index_scale = static_cast<float>(dsp::kSincPhases << kIndexBits) / stretch;
  return {static_cast<int32_t>(std::ceil(static_cast<float>(kernel.half_width) * stretch)), index_scale, static_cast<uint32_t>(index_scale)};
}

// How far Spread moves the playback of the left and right grain (cents each way, and the part of a grain's source length they start
// apart by).
constexpr double kGranularSpreadDetuneCents = 12.0;
constexpr double kGranularSpreadDesync = 0.5;

// The next grain of a voice's cloud, or false when every slot below the cap is busy (the voice's onset then stays due: see
// render_granular_instrument_frame). A note off the zone's root plays Key times that distance higher or lower. It starts at the Position, the scan's offset and the Spray, folded into the source. A
// stereo source is balanced and a mono one panned at constant power, by a pan that Spread scatters; Spread also detunes the right
// head against the left and starts it apart.
bool spawn_granular_grain(const Core &core, InstrumentNodeState &instrument, const AssetSlot &asset, uint32_t voice_index) {
  const daw_audio_granular_state &state = instrument.applied.granular;
  GranularGrain *grain = nullptr;
  for (uint32_t index = 0; index < state.max_grains; ++index) {
    if (!instrument.grains[index].active) {
      grain = &instrument.grains[index];
      break;
    }
  }
  if (asset.frame_count == 0) return true;
  if (grain == nullptr) return false;
  const GranularVoice &voice = instrument.granular_voices[voice_index];
  const double last = static_cast<double>(asset.frame_count - 1);
  if (state.freeze != 0 && instrument.granular_frozen_position < 0.0F) instrument.granular_frozen_position = state.position;
  const float position = state.freeze != 0 ? instrument.granular_frozen_position : state.position;
  const double spray = state.freeze != 0 ? 0.0
    : (next_granular_random(instrument) * 2.0 - 1.0) * static_cast<double>(state.spray) * asset.sample_rate_hz;
  const bool reverse = next_granular_random(instrument) < state.reverse_probability;
  const float pan = (next_granular_random(instrument) * 2.0F - 1.0F) * state.stereo_spread;
  const double detune_cents = (next_granular_random(instrument) * 2.0 - 1.0) * state.stereo_spread * kGranularSpreadDetuneCents;
  const double desync = (next_granular_random(instrument) * 2.0 - 1.0) * state.stereo_spread * kGranularSpreadDesync;
  double scan = 0.0;
  if (state.scan != 0 && state.freeze == 0) {
    const double distance = static_cast<double>(state.scan_distance) * last;
    scan = distance <= 0.0 ? 0.0 : state.scan_loop != 0 ? std::fmod(voice.scan_frames, distance) : std::fmin(voice.scan_frames, distance);
  }
  const float key_semitones = (static_cast<float>(voice.note) - static_cast<float>(state.root_note)) * state.key_follow;
  const double rate = std::exp2(static_cast<double>(state.pitch_semitones + key_semitones) / 12.0)
    * static_cast<double>(asset.sample_rate_hz) / core.config.sample_rate_hz;
  const uint32_t length = std::max(1U, static_cast<uint32_t>(std::lround(state.grain_size_ms * 0.001F * core.config.sample_rate_hz)));
  const double signed_rate = reverse ? -rate : rate;
  const double start = static_cast<double>(position) * last + scan + spray;
  *grain = {
    .cursor = {start, start + desync * length * rate},
    .step = {signed_rate * std::exp2(-detune_cents / 1200.0), signed_rate * std::exp2(detune_cents / 1200.0)},
    .age = 0,
    .length = length,
    .voice = voice_index,
    .window_step = static_cast<float>(dsp::kGranularWindowSize) / static_cast<float>(std::max(1U, length - 1)),
    .window_row = dsp::granular_shape_row(state.shape),
    .gain_left = asset.channel_count > 1 ? std::fmin(1.0F, 1.0F - pan) : std::sqrt((1.0F - pan) * 0.5F),
    .gain_right = asset.channel_count > 1 ? std::fmin(1.0F, 1.0F + pan) : std::sqrt((1.0F + pan) * 0.5F),
    .split = state.stereo_spread > 0.0F,
    .active = true,
  };
  for (size_t head = 0; head < grain->cursor.size(); ++head) {
    fold_head(grain->cursor[head], grain->step[head], last);
    if (state.hi_quality != 0) grain->band[head] = band_limit_of(core.sinc_kernels.granular, grain->step[head]);
  }
  return true;
}

// The planes a grain reads, with what a read needs to stay inside them.
struct GrainSource {
  std::array<const float *, 2> planes;  // a mono source reads its one plane for both channels
  uint32_t channels;
  int64_t last;
  const dsp::SincKernel *kernel;
};

// 4-point, 3rd-order Hermite (Niemitalo, "Polynomial Interpolators for High-Quality Resampling", the x-form of the Catmull-Rom spline)
// at `cursor`, the neighbours of an end frame clamped to it.
float read_hermite(const float *plane, double cursor, int64_t last) {
  const int64_t base = static_cast<int64_t>(cursor);
  const float fraction = static_cast<float>(cursor - static_cast<double>(base));
  float before;
  float now;
  float next;
  float after;
  if (base >= 1 && base + 2 <= last) {
    before = plane[base - 1];
    now = plane[base];
    next = plane[base + 1];
    after = plane[base + 2];
  } else {
    const auto at = [plane, last](int64_t frame) { return plane[std::max<int64_t>(0, std::min(last, frame))]; };
    before = at(base - 1);
    now = at(base);
    next = at(base + 1);
    after = at(base + 2);
  }
  const float slope = 0.5F * (next - before);
  const float curve = before - 2.5F * now + 2.0F * next - 0.5F * after;
  const float cubic = 0.5F * (after - before) + 1.5F * (now - next);
  return ((cubic * fraction + curve) * fraction + slope) * fraction + now;
}

// The frame a tap off the source reads: the source reflected about its first and last frames, as fold_head folds a head.
int64_t folded_frame(int64_t frame, int64_t last) {
  if (last <= 0) return 0;
  const int64_t within = ((frame % (2 * last)) + 2 * last) % (2 * last);
  return within <= last ? within : 2 * last - within;
}

// What the taps of a head have summed: the weights, and the weighted frames of each plane.
struct TapSums {
  float weights = 0.0F;
  float left = 0.0F;
  float right = 0.0F;
};

// The taps run outward from the position on both sides: the ones at and before `centre` (a frame each tap further back) and the ones
// after it. The kernel index of a tap starts at `index` and grows by the band limit's step per tap. Both sides run `reach` taps and
// advance together, so their sums do not wait on one another. A tap off the source (a frame before 0 or past `last`) reads the frame the
// head's own fold would (fold_head), so a head that turns round at an end keeps its level.
template <bool Checked, bool Stereo>
struct Taps {
  const float *table;
  const float *left_plane;
  const float *right_plane;
  int64_t last;

  void add(TapSums &sums, int64_t frame, uint32_t index) const {
    const uint32_t entry = index >> kIndexBits;
    const float *const pair = table + 2 * entry;
    const float weight = pair[0] + pair[1] * static_cast<float>(index & ((1U << kIndexBits) - 1));
    sums.weights += weight;
    if (Checked) frame = folded_frame(frame, last);
    sums.left += weight * left_plane[frame];
    if (Stereo) sums.right += weight * right_plane[frame];
  }

  TapSums sum(int64_t centre, const GranularBandLimit &band, uint32_t before_index, uint32_t after_index) const {
    TapSums before;
    TapSums after;
    for (int32_t tap = 0; tap < band.reach; ++tap, before_index += band.index_step, after_index += band.index_step) {
      add(before, centre - tap, before_index);
      add(after, centre + 1 + tap, after_index);
    }
    return {before.weights + after.weights, before.left + after.left, before.right + after.right};
  }
};

// The head at `cursor` of two planes (one plane twice for a mono read), through the kernel stretched to its band limit. Every weight
// counts toward the level, and a tap off the source reads its folded frame, so a head near an end keeps its level.
void read_band_limited(
  const dsp::SincKernel &kernel, const float *left_plane, const float *right_plane, double cursor, const GranularBandLimit &band, int64_t last,
  float *pair) {
  const int64_t centre = static_cast<int64_t>(cursor);
  const float fraction = static_cast<float>(cursor - static_cast<double>(centre));
  // The tap at the centre frame sits `fraction` frames from the position, the one after it `1 - fraction`.
  const uint32_t before_index = static_cast<uint32_t>(fraction * band.index_scale);
  const uint32_t after_index = static_cast<uint32_t>((1.0F - fraction) * band.index_scale);
  const bool inside = centre - band.reach + 1 >= 0 && centre + band.reach <= last;
  const auto sum = [&](const auto &taps) { return taps.sum(centre, band, before_index, after_index); };
  const bool stereo = left_plane != right_plane;
  const TapSums sums = inside
    ? (stereo ? sum(Taps<false, true>{kernel.table, left_plane, right_plane, last}) : sum(Taps<false, false>{kernel.table, left_plane, right_plane, last}))
    : (stereo ? sum(Taps<true, true>{kernel.table, left_plane, right_plane, last}) : sum(Taps<true, false>{kernel.table, left_plane, right_plane, last}));
  const float scale_back = sums.weights > 1e-6F ? 1.0F / sums.weights : 0.0F;
  pair[0] = sums.left * scale_back;
  pair[1] = stereo ? sums.right * scale_back : pair[0];
}

void read_grain(const GrainSource &source, const GranularGrain &grain, float *output) {
  const float *const left_plane = source.planes[0];
  const float *const right_plane = source.channels > 1 ? source.planes[1] : left_plane;
  float pair[2];
  if (grain.split) {
    for (uint32_t channel = 0; channel < 2; ++channel) {
      const float *const plane = source.planes[channel];
      if (grain.band[channel].reach > 0) {
        read_band_limited(*source.kernel, plane, plane, grain.cursor[channel], grain.band[channel], source.last, pair);
        output[channel] = pair[0];
      } else {
        output[channel] = read_hermite(plane, grain.cursor[channel], source.last);
      }
    }
    return;
  }
  if (grain.band[0].reach > 0) {
    read_band_limited(*source.kernel, left_plane, right_plane, grain.cursor[0], grain.band[0], source.last, output);
    return;
  }
  output[0] = read_hermite(left_plane, grain.cursor[0], source.last);
  output[1] = source.channels > 1 ? read_hermite(right_plane, grain.cursor[0], source.last) : output[0];
}
}  // namespace

namespace daw::audio_core_internal {

void render_sample_instrument_frame(
  Core &core,
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  float *left_output,
  float *right_output) {
  float left = 0.0F;
  float right = 0.0F;
  const daw_audio_sampler_state &state = instrument.applied.sampler;
  const uint32_t sample_rate_hz = core.config.sample_rate_hz;
  const EnvelopeFrames filter_frames = envelope_frames(state.filter_attack_ms, state.filter_decay_ms, state.filter_release_ms, sample_rate_hz);
  const bool pitch_modulated = state.lfo_enabled != 0 && state.lfo_pitch_cents != 0.0F;
  const dsp::SincKernel *kernel = state.interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD ? &core.sinc_kernels.good
    : state.interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_BEST ? &core.sinc_kernels.best : nullptr;
  // A flat filter is skipped: a low-pass at or above the audible band with no resonant peak, no envelope or LFO moving its cutoff.
  const bool filter_flat = state.filter_enabled == 0
    || (state.filter_mode == DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS && state.filter_cutoff_hz >= kFlatFilterCutoffHz && state.filter_resonance <= kFlatFilterMaxQ && state.filter_envelope_amount == 0.0F
      && (state.lfo_enabled == 0 || state.lfo_filter_hz == 0.0F));
  const dsp::SvfMode filter_mode = synth_filter_mode(state.filter_mode);
  const float highest_cutoff_hz = static_cast<float>(sample_rate_hz) * 0.45F;
  const auto render_voice = [&](SampleVoice &voice) {
    const daw_audio_sample_zone &zone = instrument.applied.zones[voice.zone];
    const bool pad = zone.ahd != 0;
    const float release_ms = voice.forced_release_ms > 0.0F ? voice.forced_release_ms : state.amp_release_ms;
    voice.amp_level = envelope_step(voice.amp_level, &voice.amp_stage, &voice.amp_release_level, voice.released,
      pad ? envelope_frames(zone.attack_ms, 0.0F, release_ms, sample_rate_hz) : envelope_frames(state.amp_attack_ms, state.amp_decay_ms, release_ms, sample_rate_hz),
      pad ? 1.0F : instrument.sampler.amp_sustain);
    voice.filter_level = envelope_step(voice.filter_level, &voice.filter_stage, &voice.filter_release_level, voice.released, filter_frames, instrument.sampler.filter_sustain);
    AssetSlot *asset = find_asset(&core, zone.asset);
    if (asset == nullptr || (voice.amp_level <= 0.0F && voice.released)) {
      voice = {};
      return;
    }
    if (pad && voice.amp_stage == 2) {
      // The attack is over: the pad holds, then its level falls linearly to silence over Decay and the voice ends.
      if (voice.hold_left > 0.0F) {
        voice.hold_left -= 1.0F;
      } else {
        voice.pad_level -= 1.0F / std::fmax(1.0F, zone.decay_ms * static_cast<float>(sample_rate_hz) / 1000.0F);
        if (voice.pad_level <= 0.0F) {
          voice = {};
          return;
        }
      }
    }
    follow_sample_zone(core, voice, zone, *asset);
    const bool one_shot = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT;
    const double loop_start = static_cast<double>(zone.loop_start_frame);
    const double loop_end = static_cast<double>(zone.loop_end_frame);
    const double fade_frames = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP ? static_cast<double>(zone.crossfade_frame_count) : 0.0;
    if (one_shot ? (voice.reverse ? voice.position < static_cast<double>(zone.start_frame) : voice.position >= static_cast<double>(zone.end_frame)) : voice.position >= loop_end) {
      if (one_shot) {
        voice = {};
        return;
      }
      // A crossfade loop has already played loop_start + fade_frames as the last of its fade, so each pass after the first starts there.
      const double cycle_start = loop_start + fade_frames;
      voice.position = cycle_start + std::fmod(voice.position - cycle_start, loop_end - cycle_start);
      voice.wrapped = true;
    }
    voice.lfo_phase += state.lfo_rate_hz / static_cast<float>(sample_rate_hz);
    voice.lfo_phase -= std::floor(voice.lfo_phase);
    const float lfo = state.lfo_enabled == 0 ? 0.0F : std::sin(6.2831853071795864769F * voice.lfo_phase);
    const double increment = pitch_modulated
      ? voice.increment * std::pow(2.0, static_cast<double>(lfo * state.lfo_pitch_cents) / 1200.0)
      : voice.increment;
    // The frame after the last loop frame is the loop start, so interpolation never reads past the loop.
    const auto sample_at = [&core, asset, one_shot, loop_start, loop_end](double position, uint32_t channel) {
      if (one_shot) return asset_sample(core, *asset, nullptr, position, channel);
      const double frame = std::floor(position);
      const double next = frame + 1.0 < loop_end ? frame + 1.0 : loop_start;
      const float first = asset_sample(core, *asset, nullptr, frame, channel);
      return first + (asset_sample(core, *asset, nullptr, next, channel) - first) * static_cast<float>(position - frame);
    };
    const uint32_t right_channel = asset->channel_count > 1 ? 1 : 0;
    const float *const planes[2]{asset->planes[0], asset->planes[right_channel]};
    const dsp::SincRegion region{
      .start = zone.start_frame, .end = zone.end_frame, .loop_start = zone.loop_start_frame, .loop_end = zone.loop_end_frame,
      .loops = !one_shot, .wrapped = voice.wrapped};
    // `second` is the read of the audio the crossfade brings in from the loop start, which is what the voice plays on from after the wrap.
    const auto read = [&](double position, bool second, float *pair) {
      if (kernel != nullptr) {
        dsp::SincRegion read_region = region;
        read_region.wrapped = region.wrapped || second;
        dsp::read_sinc(*kernel, planes, asset->channel_count > 1 ? 2 : 1, position, increment, read_region, pair);
      } else if (second) {
        pair[0] = asset_sample(core, *asset, nullptr, position, 0);
        pair[1] = asset_sample(core, *asset, nullptr, position, right_channel);
      } else {
        pair[0] = sample_at(position, 0);
        pair[1] = sample_at(position, right_channel);
      }
    };
    float pair[2];
    read(voice.position, false, pair);
    float sample_left = pair[0];
    float sample_right = pair[1];
    if (fade_frames > 0.0 && voice.position >= loop_end - fade_frames) {
      // Constant power, Ableton's default: the tail fades out as the audio from the loop start fades in.
      const double into_fade = voice.position - (loop_end - fade_frames);
      const double angle = 1.5707963267948966192 * into_fade / fade_frames;
      read(loop_start + into_fade, true, pair);
      sample_left = sample_left * static_cast<float>(std::cos(angle)) + pair[0] * static_cast<float>(std::sin(angle));
      sample_right = sample_right * static_cast<float>(std::cos(angle)) + pair[1] * static_cast<float>(std::sin(angle));
    }
    float filtered_left = sample_left;
    float filtered_right = sample_right;
    if (filter_flat) {
      voice.filter_active = false;
    } else {
      if (!voice.filter_active) {
        // Switched in under a sounding signal (or at the first frame): start from it, not from silence.
        voice.filter_active = true;
        voice.filter_countdown = 0;
        voice.filter[0].settle(sample_left);
        voice.filter[1].settle(sample_right);
      }
      if (voice.filter_countdown == 0) {
        voice.filter_countdown = kFilterControlInterval;
        const float cutoff = std::fmax(20.0F, std::fmin(
          state.filter_cutoff_hz + state.filter_envelope_amount * 20000.0F * voice.filter_level + lfo * state.lfo_filter_hz, highest_cutoff_hz));
        voice.filter_design = dsp::designSvf(filter_mode, cutoff, sample_rate_hz, state.filter_resonance);
      }
      --voice.filter_countdown;
      // The filter resets itself on a non-finite output, which is dropped as silence.
      filtered_left = static_cast<float>(voice.filter[0].process(sample_left, voice.filter_design));
      filtered_right = static_cast<float>(voice.filter[1].process(sample_right, voice.filter_design));
    }
    // A one-shot ends in a short fade, so a region that stops off zero does not click.
    const double to_region_end = voice.reverse ? voice.position - static_cast<double>(zone.start_frame) : static_cast<double>(zone.end_frame) - voice.position;
    const float end_fade = one_shot ? static_cast<float>(std::fmin(1.0, to_region_end / (kSampleEndFadeFrames * increment))) : 1.0F;
    const float gain = zone.gain * instrument.applied_output.gain * (zone.velocity_floor + (1.0F - zone.velocity_floor) * voice.velocity) * voice.amp_level * voice.pad_level
      * voice.fade_gain * end_fade * std::fmax(0.0F, 1.0F - lfo * state.lfo_amplitude);
    const PanGains &pan = equal_power_pan(
      voice.pan_gains, std::fmax(-1.0F, std::fmin(1.0F, zone.pan + instrument.applied_output.pan + lfo * state.lfo_pan)));
    left += filtered_left * gain * pan.left;
    right += filtered_right * gain * pan.right;
    voice.position += voice.reverse ? -increment : increment;
  };
  for (uint32_t index = 0; index < descriptor.voice_capacity; ++index) {
    if (instrument.sample_voices[index].active) render_voice(instrument.sample_voices[index]);
  }
  const float fade_step = 1.0F / std::fmax(1.0F, static_cast<float>(sample_rate_hz) * kVoiceStealFadeMilliseconds / 1000.0F);
  for (SampleVoice &voice : instrument.dying_sample_voices) {
    if (!voice.active) continue;
    voice.fade_gain -= fade_step;
    if (voice.fade_gain <= 0.0F) voice = {};
    else render_voice(voice);
  }
  *left_output = std::isfinite(left) ? left : 0.0F;
  *right_output = std::isfinite(right) ? right : 0.0F;
}

// The grain level that holds the output near the level of the source however grains overlap: the power of the cloud is its
// overlap (grains sounding at once, up to the cap) times the power of one window, and the sum is scaled by
// 1 / sqrt(2 * max(power, kGranularMinimumCloudPower)). A sparse cloud (a lone grain at 2 Hz) is quieter than the source by design,
// and a grain must never play louder than the source, so the floor of 0.5 keeps that gain at 1 (0 dB) at most: boosting a
// sparse cloud would clip a loud sample.
constexpr float kGranularMinimumCloudPower = 0.5F;
// The shortest period a jittered onset may draw, in periods of the density.
constexpr float kGranularMinimumPeriod = 0.02F;
constexpr float kDecibelsToOctaves = 0.16609640474F;

void render_granular_instrument_frame(
  Core &core,
  InstrumentNodeState &instrument,
  float *left_output,
  float *right_output) {
  const daw_audio_granular_state &state = instrument.applied.granular;
  // Unfreezing forgets the latched position, so freezing again latches where the position is then.
  if (state.freeze == 0) instrument.granular_frozen_position = -1.0F;
  *left_output = 0.0F;
  *right_output = 0.0F;
  AssetSlot *asset = find_asset(&core, state.asset);
  if (asset == nullptr) return;
  const EnvelopeFrames envelope = envelope_frames(state.amp_attack_ms, state.amp_decay_ms, state.amp_release_ms, core.config.sample_rate_hz);
  const double onset_advance = static_cast<double>(state.density_hz) / core.config.sample_rate_hz;
  const double scan_advance = state.scan != 0
    ? static_cast<double>(state.scan_speed) * asset->sample_rate_hz / core.config.sample_rate_hz : 0.0;
  std::array<float, kMaximumInstrumentVoices> voice_gain{};
  // The voices whose next onset is due, to share the pool's free slots between them (see below).
  std::array<uint32_t, kMaximumInstrumentVoices> due{};
  uint32_t due_count = 0;
  float gain_power = 0.0F;
  float gain_peak = 0.0F;
  bool sounding = false;
  for (uint32_t index = 0; index < voice_gain.size(); ++index) {
    GranularVoice &voice = instrument.granular_voices[index];
    if (!voice.active) continue;
    voice.amp_level = envelope_step(voice.amp_level, &voice.amp_stage, &voice.amp_release_level, voice.released, envelope, instrument.granular.amp_sustain);
    if (voice.released && voice.amp_level <= 0.0F) {
      end_granular_voice(instrument, index);
      continue;
    }
    sounding = true;
    voice_gain[index] = voice.amp_level * (1.0F - state.velocity_to_volume + state.velocity_to_volume * voice.velocity);
    gain_power += voice_gain[index] * voice_gain[index];
    gain_peak = std::fmax(gain_peak, voice_gain[index]);
    // The density is read every frame, so a change moves the next onset at once; the threshold is the period the jitter drew for it.
    voice.onset_phase += onset_advance;
    if (voice.onset_phase >= voice.onset_threshold) due[due_count++] = index;
  }
  if (!sounding) return;
  // Every voice draws its grains from the one pool. A due onset that finds no free slot stays due, and the free slots go to the
  // voices that have waited longest, so a full pool is shared between the notes of a chord instead of going to the first.
  for (uint32_t at = 1; at < due_count; ++at) {
    const uint32_t moving = due[at];
    const double lateness = instrument.granular_voices[moving].onset_phase - instrument.granular_voices[moving].onset_threshold;
    uint32_t to = at;
    while (to > 0 && instrument.granular_voices[due[to - 1]].onset_phase - instrument.granular_voices[due[to - 1]].onset_threshold < lateness) {
      due[to] = due[to - 1];
      --to;
    }
    due[to] = moving;
  }
  for (uint32_t at = 0; at < due_count; ++at) {
    GranularVoice &voice = instrument.granular_voices[due[at]];
    if (!spawn_granular_grain(core, instrument, *asset, due[at])) break;
    // A voice that waited for a slot does not catch up the onsets it missed.
    voice.onset_phase = voice.onset_phase - voice.onset_threshold > onset_advance ? 0.0 : voice.onset_phase - voice.onset_threshold;
    voice.onset_threshold = std::fmax(kGranularMinimumPeriod, 1.0F + state.jitter * (next_granular_random(instrument) * 2.0F - 1.0F));
  }
  for (GranularVoice &voice : instrument.granular_voices) {
    if (voice.active) voice.scan_frames += scan_advance;
  }
  float left = 0.0F;
  float right = 0.0F;
  const uint32_t right_channel = asset->channel_count > 1 ? 1 : 0;
  const GrainSource source{
    .planes = {asset->planes[0], asset->planes[right_channel]},
    .channels = asset->channel_count > 1 ? 2U : 1U,
    .last = static_cast<int64_t>(asset->frame_count) - 1,
    .kernel = &core.sinc_kernels.granular,
  };
  for (uint32_t index = 0; index < state.max_grains; ++index) {
    GranularGrain &grain = instrument.grains[index];
    if (!grain.active) continue;
    if (grain.age >= grain.length) {
      grain = {};
      continue;
    }
    float sample[2];
    read_grain(source, grain, sample);
    const float gain = dsp::read_granular_window(core.granular_windows.tables[grain.window_row], static_cast<float>(grain.age) * grain.window_step) * voice_gain[grain.voice];
    left += sample[0] * gain * grain.gain_left;
    right += sample[1] * gain * grain.gain_right;
    const double last = static_cast<double>(source.last);
    for (size_t head = 0; head < (grain.split ? 2U : 1U); ++head) {
      grain.cursor[head] += grain.step[head];
      fold_head(grain.cursor[head], grain.step[head], last);
    }
    ++grain.age;
  }
  // Each voice's cloud is normalised as if it played alone, and the clouds add in power: the overlap is that of the voices
  // sounding at their own levels, so a chord is as loud as one note and a note ending or starting moves it smoothly. The pool caps
  // the grains of all of them together.
  const float voices = gain_peak > 0.0F && gain_power > 0.0F ? gain_power / (gain_peak * gain_peak) : 1.0F;
  const float overlap = std::fmin(state.density_hz * state.grain_size_ms * 0.001F * voices, static_cast<float>(state.max_grains));
  const float level = std::exp2(state.volume_db * kDecibelsToOctaves)
    / std::sqrt(2.0F * std::fmax(overlap * dsp::granular_window_power(core.granular_windows, state.shape), kGranularMinimumCloudPower));
  *left_output = std::isfinite(left) ? left * level : 0.0F;
  *right_output = std::isfinite(right) ? right * level : 0.0F;
}

// A note starts a voice (a note already held only comes back if it was releasing); a note-off lets its voice's envelope run out.
// At 32 held voices a new note takes the one steal_victim gives up, and the grains it started go with it.
bool apply_granular_instrument_event(
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  const daw_audio_instrument_event &event) {
  const std::uint32_t type = portable_instrument_event_type(event.type);
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER) {
    return instrument_declares_target(descriptor, event.note)
      && set_instrument_parameter(instrument, descriptor.kind, event.note, event.value);
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON) {
    GranularVoice *slot = nullptr;
    for (GranularVoice &voice : instrument.granular_voices) {
      if (voice.active && voice.note_id == event.note_id) {
        voice.released = false;
        return true;
      }
      if (!voice.active && slot == nullptr) slot = &voice;
    }
    if (slot == nullptr) slot = steal_victim(instrument.granular_voices, static_cast<uint32_t>(instrument.granular_voices.size()));
    end_granular_voice(instrument, static_cast<uint32_t>(slot - instrument.granular_voices.data()));
    *slot = {.note_id = event.note_id, .age = instrument.granular_next_note_age++, .velocity = event.value, .note = event.note, .active = true};
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF) {
    for (GranularVoice &voice : instrument.granular_voices) {
      if (voice.active && voice.note_id == event.note_id) voice.released = true;
    }
    return true;
  }
  return type == DAW_AUDIO_INSTRUMENT_EVENT_SUSTAIN || type == DAW_AUDIO_INSTRUMENT_EVENT_EXPRESSION
    || (type >= DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND && type <= DAW_AUDIO_INSTRUMENT_EVENT_SLIDE);
}

bool apply_sample_instrument_event(
  Core &core,
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  const daw_audio_instrument_event &event) {
  const std::uint32_t type = portable_instrument_event_type(event.type);
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (!voice.active || voice.note_id != event.note_id) continue;
      const daw_audio_sample_zone &zone = instrument.zones[voice.zone];
      const bool trigger = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT && zone.envelope_mode == DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER;
      if (!trigger) voice.released = true;
    }
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER) {
    return instrument_declares_target(descriptor, event.note)
      && set_instrument_parameter(instrument, descriptor.kind, event.note, event.value);
  }
  if (type != DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON) return true;
  const daw_audio_sample_zone *selected = nullptr;
  uint32_t matching_group = 0;
  uint32_t *round_robin_cursor = nullptr;
  // Velocity is the MIDI integer (1 to 127) the value rounds to, so zones that share a boundary leave no gap.
  const uint32_t velocity = std::max(1U, static_cast<uint32_t>(std::lround(event.value * 127.0F)));
  const auto matches = [&](const daw_audio_sample_zone &zone) {
    return event.note >= zone.key_low && event.note <= zone.key_high && velocity >= zone.velocity_low && velocity <= zone.velocity_high;
  };
  for (uint32_t index = 0; index < instrument.sampler.zone_count; ++index) {
    const daw_audio_sample_zone &zone = instrument.zones[index];
    if (matches(zone)) {
      matching_group = zone.round_robin_group;
      if (matching_group == 0) {
        selected = &zone;
        break;
      }
      // A group keeps its place in the slot of its first zone, so no two groups share one.
      uint32_t first_of_group = 0;
      while (instrument.zones[first_of_group].round_robin_group != matching_group) ++first_of_group;
      round_robin_cursor = &instrument.round_robin_cursors[first_of_group];
      const uint32_t cursor = *round_robin_cursor;
      uint32_t group_count = 0;
      for (uint32_t group_index = 0; group_index < instrument.sampler.zone_count; ++group_index) {
        const daw_audio_sample_zone &candidate = instrument.zones[group_index];
        if (candidate.round_robin_group == matching_group && matches(candidate)) ++group_count;
      }
      const uint32_t selected_rank = cursor % group_count;
      for (uint32_t group_index = 0; group_index < instrument.sampler.zone_count; ++group_index) {
        const daw_audio_sample_zone &candidate = instrument.zones[group_index];
        if (candidate.round_robin_group != matching_group || !matches(candidate)) continue;
        uint32_t rank = 0;
        for (uint32_t other_index = 0; other_index < instrument.sampler.zone_count; ++other_index) {
          const daw_audio_sample_zone &other = instrument.zones[other_index];
          if (other.round_robin_group == matching_group && matches(other)
            && (other.round_robin_index < candidate.round_robin_index
              || (other.round_robin_index == candidate.round_robin_index && other_index < group_index))) {
            ++rank;
          }
        }
        if (rank == selected_rank) {
          selected = &candidate;
          break;
        }
      }
      if (selected == nullptr) selected = &zone;
      break;
    }
  }
  if (selected == nullptr) return true;
  AssetSlot *asset = find_asset(&core, selected->asset);
  if (asset == nullptr) return false;
  if (round_robin_cursor != nullptr) ++*round_robin_cursor;
  if (instrument.sampler.retrigger != 0) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (voice.active && voice.note == event.note) {
        voice.released = true;
        voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
      }
    }
  }
  if (selected->choke_group != 0) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (voice.active && instrument.zones[voice.zone].choke_group == selected->choke_group) {
        voice.released = true;
        voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
      }
    }
  }
  SampleVoice *voice = nullptr;
  for (uint32_t index = 0; index < descriptor.voice_capacity; ++index) {
    if (!instrument.sample_voices[index].active) {
      voice = &instrument.sample_voices[index];
      break;
    }
  }
  if (voice == nullptr) {
    voice = steal_victim(instrument.sample_voices, descriptor.voice_capacity);
    fade_out_voice(instrument.dying_sample_voices, *voice);
  }
  *voice = {.note_id = event.note_id, .note = event.note, .zone = static_cast<uint32_t>(selected - instrument.zones.data()),
    .velocity = event.value, .asset = selected->asset, .start_frame = selected->start_frame, .root_note = selected->root_note,
    .tune_cents = selected->tune_cents, .position = static_cast<double>(selected->reverse != 0 ? selected->end_frame - 1 : selected->start_frame),
    .increment = sample_voice_increment(core, *asset, event.note, *selected), .age = instrument.next_age++, .active = true,
    .hold_left = selected->hold_ms * static_cast<float>(core.config.sample_rate_hz) / 1000.0F, .reverse = selected->reverse != 0};
  return true;
}

// Sets the value an expression event names: for the instrument (note_id 0) or for the voices of one note (a note not sounding ignores it).
// A bend moves the voices at this frame; pressure and slide are read by the matrix as the voice renders.
void apply_expression(InstrumentNodeState &instrument, uint32_t type, uint64_t note_id, float value) {
  const auto field = [type](NoteExpression &expression) -> float & {
    return type == DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND ? expression.bend
      : type == DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE ? expression.pressure : expression.slide;
  };
  const daw_audio_synth_state &synth = instrument.applied.synth;
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL) {
    if (note_id == 0) instrument.mod_wheel = value;
    return;
  }
  const auto bend_voices = [&](auto &voices, bool whole_instrument) {
    for (InstrumentVoice &voice : voices) {
      if (!voice.active || (!whole_instrument && voice.note_id != note_id)) continue;
      if (!whole_instrument) field(voice.performance) = value;
      if (type == DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND) voice.bend_scale = voice_bend_scale(instrument, voice, synth);
    }
  };
  if (note_id == 0) field(instrument.performance) = value;
  bend_voices(instrument.voices, note_id == 0);
  if (note_id == 0) bend_voices(instrument.dying_voices, true);
}

bool apply_instrument_event(
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  const daw_audio_instrument_event &event) {
  const uint32_t capacity = descriptor.voice_capacity;
  const std::uint32_t type = portable_instrument_event_type(event.type);
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER) {
    return instrument_declares_target(descriptor, event.note)
      && set_instrument_parameter(instrument, descriptor.kind, event.note, event.value);
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_SUSTAIN) {
    instrument.sustain = event.value >= 0.5F;
    if (!instrument.sustain) {
      for (InstrumentVoice &voice : instrument.voices) {
        if (voice.active && !voice.held && voice.references == 0) voice.released = true;
      }
    }
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_EXPRESSION) {
    instrument.expression = event.value;
    return true;
  }
  if (type >= DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND && type <= DAW_AUDIO_INSTRUMENT_EVENT_SLIDE) {
    apply_expression(instrument, type, event.note_id, event.value);
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF) {
    for (InstrumentVoice &voice : instrument.voices) {
      if (!voice.active || voice.note_id != event.note_id) continue;
      if (voice.references > 1) {
        --voice.references;
      } else {
        voice.references = 0;
        voice.held = false;
        voice.released = !instrument.sustain;
      }
    }
    return true;
  }
  if (type != DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON) return false;
  bool pressed_again = false;
  for (uint32_t index = 0; index < capacity; ++index) {
    InstrumentVoice &voice = instrument.voices[index];
    if (voice.active && voice.note_id == event.note_id) {
      ++voice.references;
      voice.held = true;
      voice.released = false;
      pressed_again = true;
    }
  }
  if (pressed_again) return true;
  if (instrument.synth.voice_mode == DAW_AUDIO_SYNTH_VOICE_MODE_MONO) {
    // A Mono note takes over from the one still held: with Legato it is that note's voices that change pitch (no new envelope),
    // otherwise they fade out and the new note starts its own.
    bool taken_over = false;
    for (uint32_t index = 0; index < capacity; ++index) {
      InstrumentVoice &voice = instrument.voices[index];
      if (!voice.active || !voice.held || voice.released || voice.mode != DAW_AUDIO_SYNTH_VOICE_MODE_MONO) continue;
      if (instrument.synth.legato != 0) {
        retarget_voice(voice, event, instrument.synth.glide_ms);
        taken_over = true;
      } else {
        fade_out_voice(instrument.dying_voices, voice);
        voice = {};
      }
    }
    if (taken_over) return true;
  }
  const uint32_t count = voices_per_note(instrument.synth.voice_mode, capacity);
  uint32_t free_voices = 0;
  for (uint32_t index = 0; index < capacity; ++index) free_voices += instrument.voices[index].active ? 0U : 1U;
  while (free_voices < count) {
    // The note that gives way goes whole: a group left part-sounding would be a different chord.
    const InstrumentVoice *victim = steal_victim(instrument.voices, capacity);
    if (victim == nullptr) break;
    const uint64_t victim_note = victim->note_id;
    for (uint32_t index = 0; index < capacity; ++index) {
      InstrumentVoice &voice = instrument.voices[index];
      if (!voice.active || voice.note_id != victim_note) continue;
      fade_out_voice(instrument.dying_voices, voice);
      voice = {};
      ++free_voices;
    }
  }
  const uint64_t age = instrument.next_age++;
  uint32_t placed = 0;
  for (uint32_t index = 0; index < capacity && placed < count; ++index) {
    if (!instrument.voices[index].active) instrument.voices[index] = new_synth_voice(instrument, age, event, placed++, count);
  }
  return true;
}
}  // namespace daw::audio_core_internal
