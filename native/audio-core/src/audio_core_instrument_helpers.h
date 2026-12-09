#pragma once

#include "audio_core_internal.h"

namespace daw::audio_core_internal {

// A stage takes its knob time. Attack is at least 1 ms; decay and release at least kMinimumStageMilliseconds, because a stage
// of one frame is a step in the output (a click).
struct EnvelopeFrames {
  float attack;
  float decay;
  float release;
  float sustain_follow;
};

constexpr float kMinimumStageMilliseconds = 2.0F;
constexpr float kSustainFollowSeconds = 0.002F;
constexpr uint32_t kFilterControlInterval = 16;
constexpr float kFlatFilterCutoffHz = 18000.0F;
constexpr float kFlatFilterMaxQ = 0.71F;
constexpr float kSampleEndFadeFrames = 64.0F;

inline EnvelopeFrames envelope_frames(float attack_ms, float decay_ms, float release_ms, uint32_t sample_rate_hz) {
  const float rate = static_cast<float>(sample_rate_hz);
  const auto frames = [rate](float ms) { return std::fmax(1.0F, ms * rate / 1000.0F); };
  return {frames(std::fmax(1.0F, attack_ms)), frames(std::fmax(kMinimumStageMilliseconds, decay_ms)),
    frames(std::fmax(kMinimumStageMilliseconds, release_ms)),
    1.0F / frames(kSustainFollowSeconds * 1000.0F)};
}

inline float envelope_step(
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

template <typename Voice>
inline Voice *steal_victim(std::array<Voice, kMaximumInstrumentVoices> &voices, uint32_t capacity) {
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

template <typename Voice>
inline void fade_out_voice(std::array<Voice, kMaximumDyingVoices> &dying, const Voice &voice) {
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

inline const PanGains &equal_power_pan(PanGains &cached, float pan) {
  if (cached.pan != pan) {
    const float angle = (pan + 1.0F) * 0.7853981633974483096F;
    cached = {pan, std::cos(angle) * 1.4142135623730950488F, std::sin(angle) * 1.4142135623730950488F};
  }
  return cached;
}

inline dsp::SvfMode synth_filter_mode(uint32_t mode) {
  return mode == DAW_AUDIO_SYNTH_FILTER_MODE_HIGHPASS ? dsp::SvfMode::HighPass
    : mode == DAW_AUDIO_SYNTH_FILTER_MODE_BANDPASS ? dsp::SvfMode::BandPass
    : mode == DAW_AUDIO_SYNTH_FILTER_MODE_NOTCH ? dsp::SvfMode::Notch
    : dsp::SvfMode::LowPass;
}

inline float next_granular_random(InstrumentNodeState &instrument) {
  instrument.granular_random_state = instrument.granular_random_state * 1664525U + 1013904223U;
  return static_cast<float>(instrument.granular_random_state) / 4294967296.0F;
}

}  // namespace daw::audio_core_internal
