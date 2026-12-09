#include "audio_core_internal.h"
#include "audio_core_instrument_helpers.h"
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

// All Sound Off: every note stops and its controllers reset, but the sound goes out over a few milliseconds, not in one sample (a step
// in the output is a click). Synth voices fade in the slots of stolen voices; sampled and granular voices take the forced release a choke does.
void sound_off_instrument_state(InstrumentNodeState &instrument) {
  for (InstrumentVoice &voice : instrument.voices) {
    if (voice.active) fade_out_voice(instrument.dying_voices, voice);
  }
  instrument.voices = {};
  for (SampleVoice &voice : instrument.sample_voices) {
    if (!voice.active) continue;
    voice.released = true;
    voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
  }
  for (GranularVoice &voice : instrument.granular_voices) {
    if (!voice.active) continue;
    voice.released = true;
    voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
  }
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

namespace daw::audio_core_internal {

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
  const std::uint32_t type = portable_instrument_event_type(event);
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
