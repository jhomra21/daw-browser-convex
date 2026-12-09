// Shared measurement helpers for the DSP harness (dsp_harness_*.cpp). Each group prints its measurements and counts failures.
#pragma once

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <vector>

namespace harness {

constexpr double kPi = 3.14159265358979323846;

inline int failures = 0;

inline void expect(bool ok, const char *what, double value) {
  std::printf("%s %s = %.6f\n", ok ? "PASS" : "FAIL", what, value);
  if (!ok) ++failures;
}

inline double to_db(double ratio) { return 20.0 * std::log10(std::max(ratio, 1.0e-12)); }

// Deterministic white noise in [-amplitude, amplitude].
class Noise {
 public:
  explicit Noise(uint32_t seed) : state_(seed == 0 ? 1U : seed) {}
  double next(double amplitude) {
    state_ ^= state_ << 13U;
    state_ ^= state_ >> 17U;
    state_ ^= state_ << 5U;
    return amplitude * (static_cast<double>(state_) / 2147483647.5 - 1.0);
  }

 private:
  uint32_t state_;
};

inline std::vector<float> sine(double hz, double rate, double amplitude, size_t frames) {
  std::vector<float> out(frames);
  for (size_t i = 0; i < frames; ++i) out[i] = static_cast<float>(amplitude * std::sin(2.0 * kPi * hz * static_cast<double>(i) / rate));
  return out;
}

inline std::vector<float> noise(uint32_t seed, double amplitude, size_t frames) {
  Noise source(seed);
  std::vector<float> out(frames);
  for (float &sample : out) sample = static_cast<float>(source.next(amplitude));
  return out;
}

// Largest difference between neighbouring samples in [from, to).
template <class Signal>
inline double max_step(const Signal &x, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t i = std::max<size_t>(from, 1); i < to; ++i) largest = std::max(largest, std::fabs(static_cast<double>(x[i]) - static_cast<double>(x[i - 1])));
  return largest;
}

// Largest second difference in [from, to): a kink or a step shows as a spike where a sine's stays below A (2 pi f / fs)^2.
template <class Signal>
inline double max_curvature(const Signal &x, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t i = std::max<size_t>(from, 2); i < to; ++i) {
    largest = std::max(largest, std::fabs(static_cast<double>(x[i]) - 2.0 * static_cast<double>(x[i - 1]) + static_cast<double>(x[i - 2])));
  }
  return largest;
}

template <class Signal>
inline double rms(const Signal &x, size_t from, size_t to) {
  double sum = 0.0;
  for (size_t i = from; i < to; ++i) sum += static_cast<double>(x[i]) * static_cast<double>(x[i]);
  return std::sqrt(sum / static_cast<double>(to - from));
}

template <class A, class B>
inline double max_difference(const A &a, const B &b, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t i = from; i < to; ++i) largest = std::max(largest, std::fabs(static_cast<double>(a[i]) - static_cast<double>(b[i])));
  return largest;
}

template <class Signal>
inline bool all_finite(const Signal &x) {
  return std::all_of(x.begin(), x.end(), [](auto sample) { return std::isfinite(static_cast<double>(sample)); });
}

// `passes` cascaded RBJ second-order high-passes at `hz` (Butterworth Q), for click detection: a tone a few octaves under `hz` leaks
// 12 dB per pass per octave, so four passes keep it under what the filter itself makes.
inline std::vector<double> highpass(const std::vector<double> &x, double hz, double rate, int passes) {
  const double w = 2.0 * kPi * hz / rate;
  const double alpha = std::sin(w) / (2.0 * 0.70710678118654752);
  const double a0 = 1.0 + alpha;
  const double b0 = 0.5 * (1.0 + std::cos(w)) / a0, b1 = -(1.0 + std::cos(w)) / a0, a1 = -2.0 * std::cos(w) / a0, a2 = (1.0 - alpha) / a0;
  std::vector<double> out = x;
  for (int pass = 0; pass < passes; ++pass) {
    double x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0;
    for (double &sample : out) {
      const double y = b0 * sample + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = sample; y2 = y1; y1 = y;
      sample = y;
    }
  }
  return out;
}

inline void fft(std::vector<std::complex<double>> &data) {
  const size_t size = data.size();
  for (size_t index = 1, other = 0; index < size; ++index) {
    size_t bit = size >> 1;
    for (; other & bit; bit >>= 1) other ^= bit;
    other ^= bit;
    if (index < other) std::swap(data[index], data[other]);
  }
  for (size_t length = 2; length <= size; length <<= 1) {
    const std::complex<double> step = std::polar(1.0, -2.0 * kPi / static_cast<double>(length));
    for (size_t start = 0; start < size; start += length) {
      std::complex<double> twiddle = 1.0;
      for (size_t index = 0; index < length / 2; ++index, twiddle *= step) {
        const std::complex<double> even = data[start + index];
        const std::complex<double> odd = data[start + index + length / 2] * twiddle;
        data[start + index] = even + odd;
        data[start + index + length / 2] = even - odd;
      }
    }
  }
}

// The largest spectral line in dBFS (a full-scale sine reads 0) outside the fundamental's skirt, for a coherent tone: the bin
// of hz is hz * size / rate. The 4-term Blackman-Harris window keeps the skirt under -92 dB, so what is left is alias or noise.
inline double peak_spur_dbfs(const std::vector<float> &x, size_t from, size_t size, double hz, double rate) {
  std::vector<std::complex<double>> data(size);
  double window_sum = 0.0;
  for (size_t n = 0; n < size; ++n) {
    const double phase = 2.0 * kPi * static_cast<double>(n) / static_cast<double>(size);
    const double window = 0.35875 - 0.48829 * std::cos(phase) + 0.14128 * std::cos(2.0 * phase) - 0.01168 * std::cos(3.0 * phase);
    window_sum += window;
    data[n] = window * static_cast<double>(x[from + n]);
  }
  fft(data);
  const double centre = hz * static_cast<double>(size) / rate;
  double largest = 0.0;
  for (size_t bin = 1; bin < size / 2; ++bin) {
    if (std::fabs(static_cast<double>(bin) - centre) <= 8.0) continue;
    largest = std::max(largest, std::abs(data[bin]));
  }
  return to_db(2.0 * largest / window_sum);
}

// Group entry points, one per translation unit (dsp_harness_test.cpp dispatches on the group name).
int run_kernel_group(const char *group);
int run_graph_group(const char *group);
int run_synth_group(const char *group);

}  // namespace harness
