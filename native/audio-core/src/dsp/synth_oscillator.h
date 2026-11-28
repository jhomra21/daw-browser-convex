#pragma once

#include "biquad.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace daw::audio_core::dsp {

// The Synth's band-limited oscillators. Every edge of a wave is corrected over four samples: a jump by a polyBLEP, a corner by
// a polyBLAMP. Both are the residual of the cubic B-spline kernel (support four samples, zeros of order four at every multiple of
// the sample rate), so the correction is the naive wave minus the wave convolved with that kernel, in closed form. The phase is a
// double so a low note keeps its tuning over a long hold.
//
// Shape 0 is the classic wave. Past it each wave moves the way a Drift oscillator's Shape does, without a fixed meaning for the
// knob: the square narrows its pulse (50% down to 5%, with the DC taken out), the saw subtracts a copy of itself half a cycle
// later (an inverted square at full Shape), the triangle leans toward a saw (the peak moves from 50% to 95% of the cycle), the sine ignores it.
enum class SynthWave : uint32_t { Sine = 0, Square = 1, Sawtooth = 2, Triangle = 3 };

// bl(x) - step(x) for a unit up-step at x = 0, with x in samples from the edge; zero outside four samples.
inline double synthBlepResidual(double x) {
  const double a = std::fabs(x);
  if (a >= 2.0) return 0.0;
  const double before = a < 1.0 ? 0.5 - a * (2.0 / 3.0 - a * a * (1.0 / 3.0 - a * (1.0 / 8.0))) : (2.0 - a) * (2.0 - a) * (2.0 - a) * (2.0 - a) / 24.0;
  return x < 0.0 ? before : -before;
}

// bl(x) - max(x, 0) for a unit-slope corner at x = 0 (the integral of the step residual); even in x.
inline double synthBlampResidual(double x) {
  const double a = std::fabs(x);
  if (a >= 2.0) return 0.0;
  if (a >= 1.0) return (2.0 - a) * (2.0 - a) * (2.0 - a) * (2.0 - a) * (2.0 - a) / 120.0;
  return 7.0 / 30.0 - a * (0.5 - a * (1.0 / 3.0 - a * a * (1.0 / 12.0 - a / 40.0)));
}

namespace synth_oscillator_detail {

constexpr double kTwoPi = 6.283185307179586476925286766559;

// The signed distance in phase from `edge` to `phase`, wrapped into [-0.5, 0.5).
inline double distance(double phase, double edge) {
  const double d = phase - edge;
  return d >= 0.5 ? d - 1.0 : (d < -0.5 ? d + 1.0 : d);
}

// The residuals only exist within two samples of an edge, so the division waits for that test.
inline double jump(double phase, double edge, double increment) {
  const double d = distance(phase, edge);
  return std::fabs(d) < 2.0 * increment ? synthBlepResidual(d / increment) : 0.0;
}

inline double corner(double phase, double edge, double increment) {
  const double d = distance(phase, edge);
  return std::fabs(d) < 2.0 * increment ? synthBlampResidual(d / increment) : 0.0;
}

inline double saw(double phase, double increment) {
  return 2.0 * phase - 1.0 - 2.0 * jump(phase, 0.0, increment);
}

}  // namespace synth_oscillator_detail

// The wave at `phase` (cycles, 0 to 1) for an oscillator that advances `increment` cycles per sample, shape 0 to 1.
inline double synthOscillator(SynthWave wave, double phase, double increment, double shape) {
  namespace detail = synth_oscillator_detail;
  if (wave == SynthWave::Sine) return std::sin(detail::kTwoPi * phase);
  const double step = increment < 0.25 ? increment : 0.25;
  // Away from every edge (nearly every sample) the wave is its naive form.
  const double reach = 2.0 * step;
  if (wave == SynthWave::Sawtooth && shape <= 0.0 && phase >= reach && phase <= 1.0 - reach) return 2.0 * phase - 1.0;
  if (wave == SynthWave::Square) {
    const double width = 0.5 - 0.45 * shape;
    const double level = phase < width ? 1.0 : -1.0;
    const double offset = 1.0 - 2.0 * width;
    if (std::fabs(phase - width) >= reach && phase >= reach && phase <= 1.0 - reach) return level + offset;
    return level + 2.0 * detail::jump(phase, 0.0, step) - 2.0 * detail::jump(phase, width, step) + offset;
  }
  if (wave == SynthWave::Sawtooth) {
    const double value = detail::saw(phase, step);
    if (shape <= 0.0) return value;
    const double later = phase + 0.5 - std::floor(phase + 0.5);
    return value - shape * detail::saw(later, step);
  }
  // A triangle with its peak at `peak` of the cycle; the slopes are 2 / peak and -2 / (1 - peak) per cycle.
  const double peak = 0.5 + 0.45 * shape;
  const double value = phase < peak ? -1.0 + 2.0 * phase / peak : 1.0 - 2.0 * (phase - peak) / (1.0 - peak);
  const double slopeChange = 2.0 / (peak * (1.0 - peak)) * step;
  return value + slopeChange * (detail::corner(phase, 0.0, step) - detail::corner(phase, peak, step));
}

// One oscillator of a voice: its phase and, with oversampling, the filter that brings the 2x output back down. The 2x path
// evaluates the wave twice per sample at half the increment (a wave needs no up-sampler), filters both and keeps the second.
class SynthOscillator {
 public:

  void reset() {
    phase_ = 0.0;
    for (Biquad<double> &stage : cut_) stage.reset();
  }

  void setPhase(double phase) { phase_ = phase; }

  double next(SynthWave wave, double increment, double shape, bool oversampled) {
    if (!oversampled) return synthOscillator(wave, advance(increment), increment, shape);
    return oversampledNext(wave, increment, shape);
  }

 private:
  // Out of line so the 1x path stays small enough for the voice loop to keep inlining.
  [[gnu::noinline]] double oversampledNext(SynthWave wave, double increment, double shape) {
    const double half = 0.5 * increment;
    cut(synthOscillator(wave, advance(half), half, shape));
    return cut(synthOscillator(wave, advance(half), half, shape));
  }

  // The anti-alias filter of the decimation. A half-band is 6 dB down at the base Nyquist wherever its transition sits, so a partial
  // at 24.02 kHz would fold to 23.98 kHz at -6 dB; these three notch sections (zeros and poles found by a search for a flat band
  // to 0.198 of the 2x rate and -34 dB from 0.249) are -36 dB there. At 48 kHz: within 0.2 dB to 19 kHz, -2 dB at 20 kHz,
  // -22 dB at 23 kHz. The fractions of the rate are the same at any base rate, so the coefficients are constants.
  double cut(double x) {
    static constexpr std::array<BiquadCoefficients, 3> kSections{{
      {.b0 = 0.346446153843, .b1 = 0.649749392766, .b2 = 0.346446153843, .a1 = -0.438828703935, .a2 = 0.781470404388},
      {.b0 = 0.274052580545, .b1 = 0.0182519578037, .b2 = 0.274052580545, .a1 = -0.614554901649, .a2 = 0.180912020542},
      {.b0 = 0.370168404053, .b1 = 0.425063377113, .b2 = 0.370168404053, .a1 = -0.263490345675, .a2 = 0.428890530893}}};
    for (size_t i = 0; i < kSections.size(); ++i) x = cut_[i].process(x, kSections[i]);
    return x;
  }

  double advance(double increment) {
    phase_ += increment;
    if (!(phase_ < 1.0)) {  // also true for NaN
      phase_ -= std::floor(phase_);
      if (!std::isfinite(phase_)) phase_ = 0.0;
    }
    return phase_;
  }

  double phase_ = 0.0;
  std::array<Biquad<double>, 3> cut_;
};

}  // namespace daw::audio_core::dsp
