#pragma once

#include "polyphase_iir_half_band.h"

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
  const double step = std::fmin(increment, 0.25);
  if (wave == SynthWave::Sine) return std::sin(detail::kTwoPi * phase);
  if (wave == SynthWave::Square) {
    const double width = 0.5 - 0.45 * shape;
    const double level = phase < width ? 1.0 : -1.0;
    return level + 2.0 * detail::jump(phase, 0.0, step) - 2.0 * detail::jump(phase, width, step) - (2.0 * width - 1.0);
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

// One oscillator of a voice: its phase and, with oversampling, the half-band that brings the 2x output back down. The 2x path
// evaluates the wave twice per sample at half the increment (a wave needs no up-sampler) and delays the output by about three samples.
class SynthOscillator {
 public:
  void reset() {
    phase_ = 0.0;
    halfBand_.reset();
  }

  double next(SynthWave wave, double increment, double shape, bool oversampled) {
    if (!oversampled) return synthOscillator(wave, advance(increment), increment, shape);
    const double half = 0.5 * increment;
    const double first = synthOscillator(wave, advance(half), half, shape);
    const double second = synthOscillator(wave, advance(half), half, shape);
    return halfBand_.down(first, second);
  }

 private:
  double advance(double increment) {
    phase_ += increment;
    phase_ -= std::floor(phase_);
    if (!std::isfinite(phase_)) phase_ = 0.0;
    return phase_;
  }

  double phase_ = 0.0;
  PolyphaseIirHalfBand2x halfBand_;
};

}  // namespace daw::audio_core::dsp
