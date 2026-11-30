#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

// The grain windows, tabulated once when a core is created and read with a linear interpolation: a grain costs two loads and a
// multiply-add a frame instead of a cosine or an exponential. 1024 entries keep the interpolation within 1e-5 of the closed form.
namespace daw::audio_core::dsp {

inline constexpr uint32_t kGranularWindowSize = 1024;

// Shape morphs the window, 0 to 1. The table bank holds it at kGranularShapeRows + 1 evenly spaced shapes (0.5 is one of them, the
// Hann exactly); a grain fixes its shape when it starts and reads the row nearest to it, so a grain reads one table whatever Shape is.
inline constexpr uint32_t kGranularShapeRows = 32;

// Granulator III's Classic grain: from the sharp attack and exponential decay at 0, through the smooth crossfade (the Hann) at 0.5, to
// the mirror image of the sharp end, an exponential attack and an abrupt end, at 1. Both ends of every shape are zero.
inline constexpr float kSharpAttackPhase = 0.03F;
inline constexpr float kSharpDecayRate = 5.0F;

inline float sharp_window(float x) {
  const float edge = std::exp(-kSharpDecayRate);
  const float attack = x < kSharpAttackPhase ? 0.5F - 0.5F * std::cos(3.14159265358979323846F * x / kSharpAttackPhase) : 1.0F;
  return attack * (std::exp(-kSharpDecayRate * x) - edge) / (1.0F - edge);
}

// The window of `shape` at `phase` (0 to 1 over the grain): the Hann crossfaded into the sharp window as the shape leaves 0.5,
// mirrored above it.
inline float granular_window(float shape, float phase) {
  const float clamped = std::fmax(0.0F, std::fmin(1.0F, phase));
  const bool mirrored = shape > 0.5F;
  const float x = mirrored ? 1.0F - clamped : clamped;
  const float crossfade = 2.0F * (mirrored ? 1.0F - shape : shape);
  const float hann = 0.5F - 0.5F * std::cos(6.2831853071795864769F * x);
  return hann * crossfade + sharp_window(x) * (1.0F - crossfade);
}

// One table a shape row, with a guard entry so the interpolation at the last index stays inside it, and the mean of the squared
// window over the grain: how much power a grain carries, for the level normalisation.
struct GranularWindows {
  std::array<std::array<float, kGranularWindowSize + 1>, kGranularShapeRows + 1> tables{};
  std::array<float, kGranularShapeRows + 1> power{};
};

// Built when a core is created: it calls cos and exp per entry.
inline void build_granular_windows(GranularWindows &windows) {
  for (uint32_t row = 0; row <= kGranularShapeRows; ++row) {
    double squares = 0.0;
    for (uint32_t index = 0; index <= kGranularWindowSize; ++index) {
      const float value = granular_window(static_cast<float>(row) / static_cast<float>(kGranularShapeRows),
        static_cast<float>(index) / static_cast<float>(kGranularWindowSize));
      windows.tables[row][index] = value;
      squares += static_cast<double>(value) * value * (index == 0 || index == kGranularWindowSize ? 0.5 : 1.0);
    }
    windows.power[row] = static_cast<float>(squares / kGranularWindowSize);
  }
}

// The table row nearest to a shape.
inline uint32_t granular_shape_row(float shape) {
  return static_cast<uint32_t>(std::lround(std::fmax(0.0F, std::fmin(1.0F, shape)) * static_cast<float>(kGranularShapeRows)));
}

// The mean squared window of a shape, interpolated between the rows around it so the level follows a smoothed Shape continuously.
inline float granular_window_power(const GranularWindows &windows, float shape) {
  const float position = std::fmax(0.0F, std::fmin(1.0F, shape)) * static_cast<float>(kGranularShapeRows);
  const uint32_t row = std::min(static_cast<uint32_t>(position), kGranularShapeRows - 1);
  return windows.power[row] + (windows.power[row + 1] - windows.power[row]) * (position - static_cast<float>(row));
}

// The window at `position` table entries (0 to kGranularWindowSize), linearly interpolated.
inline float read_granular_window(const std::array<float, kGranularWindowSize + 1> &table, float position) {
  const uint32_t index = std::min(static_cast<uint32_t>(position), kGranularWindowSize - 1);
  return table[index] + (table[index + 1] - table[index]) * (position - static_cast<float>(index));
}

}  // namespace daw::audio_core::dsp
