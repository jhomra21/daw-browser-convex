#pragma once

#include "daw/audio_core.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

// The grain windows, each tabulated once when a core is created and read with a linear interpolation: a grain costs two loads and a
// multiply-add a frame instead of a cosine or an exponential. 1024 entries keep the interpolation within 1e-5 of the closed form (the
// Tukey, whose second derivative is the largest, reaches 9.4e-6).
namespace daw::audio_core::dsp {

inline constexpr uint32_t kGranularWindowSize = 1024;

// The Gaussian is cut at 0.18 of the grain length per sigma; its value at the grain edge, exp(-0.5 * (0.5 / 0.18)^2), is taken off and
// the rest rescaled, so it reaches zero at both edges like the Hann.
inline constexpr float kGaussianSigma = 0.18F;
inline constexpr float kGaussianEdge = 0.0211097F;

// The window at `phase` (0 to 1 over the grain).
inline float granular_window(uint32_t shape, float phase) {
  const float x = std::fmax(0.0F, std::fmin(1.0F, phase));
  if (shape == DAW_AUDIO_GRANULAR_WINDOW_TUKEY) {
    if (x < 0.25F) return 0.5F * (1.0F - std::cos(12.5663706143591729538F * x));
    if (x > 0.75F) return 0.5F * (1.0F - std::cos(12.5663706143591729538F * (1.0F - x)));
    return 1.0F;
  }
  if (shape == DAW_AUDIO_GRANULAR_WINDOW_GAUSSIAN) {
    const float normalized = (x - 0.5F) / kGaussianSigma;
    return std::fmax(0.0F, (std::exp(-0.5F * normalized * normalized) - kGaussianEdge) / (1.0F - kGaussianEdge));
  }
  return 0.5F - 0.5F * std::cos(6.2831853071795864769F * x);
}

// One table a shape, with a guard entry so the interpolation at the last index stays inside it.
struct GranularWindows {
  std::array<std::array<float, kGranularWindowSize + 1>, DAW_AUDIO_GRANULAR_WINDOW_GAUSSIAN + 1> tables{};
};

// Built when a core is created: it calls cos and exp per entry.
inline void build_granular_windows(GranularWindows &windows) {
  for (uint32_t shape = 0; shape < windows.tables.size(); ++shape) {
    for (uint32_t index = 0; index <= kGranularWindowSize; ++index) {
      windows.tables[shape][index] = granular_window(shape, static_cast<float>(index) / static_cast<float>(kGranularWindowSize));
    }
  }
}

// The window at `position` table entries (0 to kGranularWindowSize), linearly interpolated.
inline float read_granular_window(const std::array<float, kGranularWindowSize + 1> &table, float position) {
  const uint32_t index = std::min(static_cast<uint32_t>(position), kGranularWindowSize - 1);
  return table[index] + (table[index + 1] - table[index]) * (position - static_cast<float>(index));
}

}  // namespace daw::audio_core::dsp
