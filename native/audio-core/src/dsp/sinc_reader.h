#pragma once

#include "numeric_safety.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <new>

// Windowed-sinc reading of a sample at a fractional position: the Good and Best interpolation of the sampler and drum rack voices
// (Julius O. Smith, "Digital Audio Resampling", Implementation: a table of the windowed sinc, linearly interpolated between entries).
//
// The kernel is a Kaiser-windowed sinc with a cutoff at the source's Nyquist, tabulated at kSincPhases entries per source frame. A read
// sums the taps around the position with their table weights and divides by the sum of the weights, so a constant keeps its level at
// any position and ratio. Reading faster than the source (ratio > 1) stretches the kernel by the ratio, which puts the cutoff at half the
// output rate; the stretch is capped at kSincMaxStretch (two octaves up), past which the cutoff stays there and content above it can
// still fold. Taps outside the region read zero, and a loop's taps wrap around the loop, so a read never uses audio the zone does not play.
namespace daw::audio_core::dsp {

inline constexpr uint32_t kSincPhases = 512;
inline constexpr float kSincMaxStretch = 4.0F;
inline constexpr uint32_t kSincGoodHalfWidth = 8;
inline constexpr uint32_t kSincBestHalfWidth = 16;
inline constexpr uint32_t kSincGranularHalfWidth = 8;
inline constexpr uint32_t kSincMaxTaps = 2 * kSincBestHalfWidth * static_cast<uint32_t>(kSincMaxStretch);

struct SincKernel {
  uint32_t half_width = 0;
  // half_width * kSincPhases + 2 entries: the kernel at u = i / kSincPhases source frames from its centre, zero from half_width on.
  const float *table = nullptr;
};

// Granular HQ stores each sample as an entry and a fixed-point interpolation delta, unlike the sampler's float table.
struct GranularBandLimitKernel {
  uint32_t half_width = 0;
  const float *pairs = nullptr;
};

struct SincKernels {
  std::unique_ptr<float[]> storage;
  // Each granular pair holds an entry and its weight delta per 1/65536 of an entry, so a weight
  // between two entries is one multiply and add. Its Kaiser beta of 6.6 clears the harness's alias row (15 kHz, 12 semitones up) and
  // its 2 kHz interpolation row at +7 semitones; the Good beta of 6.2 misses the second.
  std::unique_ptr<float[]> granular_pairs;
  SincKernel good;
  SincKernel best;
  GranularBandLimitKernel granular;
};

inline double bessel_i0(double x) {
  double sum = 1.0;
  double term = 1.0;
  for (int k = 1; k < 64 && term > 1e-18 * sum; ++k) {
    term *= (x / (2.0 * k)) * (x / (2.0 * k));
    sum += term;
  }
  return sum;
}

// Built when a core is created: it calls sin and the Bessel series per entry.
inline bool build_sinc_kernels(SincKernels &kernels) {
  constexpr uint32_t kGoodSize = kSincGoodHalfWidth * kSincPhases + 2;
  constexpr uint32_t kBestSize = kSincBestHalfWidth * kSincPhases + 2;
  // Zeros for one source frame past the half-width: a stretched read walks its last tap up to that far beyond it.
  constexpr uint32_t kGranularEntries = (kSincGranularHalfWidth + 1) * kSincPhases + 1;
  kernels.storage.reset(new (std::nothrow) float[kGoodSize + kBestSize]);
  kernels.granular_pairs.reset(new (std::nothrow) float[2 * kGranularEntries]);
  const std::unique_ptr<float[]> granular_plain(new (std::nothrow) float[kGranularEntries + 1]());
  if (kernels.storage == nullptr || kernels.granular_pairs == nullptr || granular_plain == nullptr) return false;
  const auto fill = [](float *table, uint32_t half_width, double beta) {
    const double normaliser = bessel_i0(beta);
    for (uint32_t index = 0; index < half_width * kSincPhases; ++index) {
      const double u = static_cast<double>(index) / kSincPhases;
      const double ratio = u / half_width;
      const double sinc = index == 0 ? 1.0 : std::sin(3.14159265358979323846 * u) / (3.14159265358979323846 * u);
      table[index] = static_cast<float>(sinc * bessel_i0(beta * std::sqrt(1.0 - ratio * ratio)) / normaliser);
    }
    table[half_width * kSincPhases] = table[half_width * kSincPhases + 1] = 0.0F;
  };
  // Beta sets the stopband: 16 taps reach -64 dB at the passband's 18 kHz edge, 32 taps -91 dB.
  fill(kernels.storage.get(), kSincGoodHalfWidth, 6.2);
  fill(kernels.storage.get() + kGoodSize, kSincBestHalfWidth, 9.0);
  fill(granular_plain.get(), kSincGranularHalfWidth, 6.6);
  for (uint32_t entry = 0; entry < kGranularEntries; ++entry) {
    kernels.granular_pairs[2 * entry] = granular_plain[entry];
    kernels.granular_pairs[2 * entry + 1] = (granular_plain[entry + 1] - granular_plain[entry]) * (1.0F / 65536.0F);
  }
  kernels.granular = {kSincGranularHalfWidth, kernels.granular_pairs.get()};
  kernels.good = {kSincGoodHalfWidth, kernels.storage.get()};
  kernels.best = {kSincBestHalfWidth, kernels.storage.get() + kGoodSize};
  return true;
}

// The frames a voice may read: a one-shot reads [start, end); a loop reads [start, loop_end) on its first pass and the loop alone once
// `wrapped`, taps past the loop end or before its start (after a wrap) coming round the loop.
struct SincRegion {
  int64_t start = 0;
  int64_t end = 0;
  int64_t loop_start = 0;
  int64_t loop_end = 0;
  bool loops = false;
  bool wrapped = false;
};

// The source frame a tap reads, or -1 for a tap that reads silence.
inline int64_t sinc_source_frame(int64_t frame, const SincRegion &region) {
  if (!region.loops) return frame >= region.start && frame < region.end ? frame : -1;
  const int64_t length = region.loop_end - region.loop_start;
  if (frame >= region.loop_end) return region.loop_start + (frame - region.loop_start) % length;
  if (frame >= region.loop_start) return frame;
  if (region.wrapped) {
    const int64_t offset = (frame - region.loop_start) % length;
    return region.loop_start + (offset < 0 ? offset + length : offset);
  }
  return frame >= region.start ? frame : -1;
}

// Reads `channels` (1 or 2) planes at `position`, `ratio` source frames per output frame. A mono source fills both outputs.
inline void read_sinc(
  const SincKernel &kernel,
  const float *const *planes,
  uint32_t channels,
  double position,
  double ratio,
  const SincRegion &region,
  float *output) {
  const int64_t centre = static_cast<int64_t>(std::floor(position));
  const float fraction = static_cast<float>(position - static_cast<double>(centre));
  const float stretch = static_cast<float>(std::min(std::max(ratio, 1.0), static_cast<double>(kSincMaxStretch)));
  float sums[2]{};
  if (stretch == 1.0F && fraction == 0.0F) {
    // The kernel is zero at every other frame: the read is the frame itself.
    const int64_t frame = sinc_source_frame(centre, region);
    for (uint32_t channel = 0; channel < channels; ++channel) sums[channel] = frame < 0 ? 0.0F : planes[channel][frame];
  } else {
    const int32_t reach = static_cast<int32_t>(std::ceil(static_cast<float>(kernel.half_width) * stretch));
    const int32_t count = 2 * reach;
    const int64_t first = centre - reach + 1;
    const float scale = static_cast<float>(kSincPhases) / stretch;
    const float limit = static_cast<float>(kernel.half_width * kSincPhases);
    float weights[kSincMaxTaps];
    float total = 0.0F;
    for (int32_t tap = 0; tap < count; ++tap) {
      const float distance = static_cast<float>(tap - reach + 1) - fraction;
      const float index = std::min(std::fabs(distance) * scale, limit);
      const uint32_t entry = static_cast<uint32_t>(index);
      const float weight = kernel.table[entry] + (kernel.table[entry + 1] - kernel.table[entry]) * (index - static_cast<float>(entry));
      weights[tap] = weight;
      total += weight;
    }
    const int64_t low = region.loops && region.wrapped ? region.loop_start : region.start;
    const int64_t high = region.loops ? region.loop_end : region.end;
    const bool inside = first >= low && first + count <= high;
    for (uint32_t channel = 0; channel < channels; ++channel) {
      const float *plane = planes[channel];
      float sum = 0.0F;
      if (inside) {
        for (int32_t tap = 0; tap < count; ++tap) sum += weights[tap] * plane[first + tap];
      } else {
        for (int32_t tap = 0; tap < count; ++tap) {
          const int64_t frame = sinc_source_frame(first + tap, region);
          if (frame >= 0) sum += weights[tap] * plane[frame];
        }
      }
      sums[channel] = total > 1e-6F ? sum / total : 0.0F;
    }
  }
  // A non-finite sum reads as silence, and the tail of a quiet sample does not reach the output as denormals.
  for (uint32_t channel = 0; channel < channels; ++channel) output[channel] = std::isfinite(sums[channel]) ? flushDenormal(sums[channel]) : 0.0F;
  if (channels == 1) output[1] = output[0];
}

}  // namespace daw::audio_core::dsp
