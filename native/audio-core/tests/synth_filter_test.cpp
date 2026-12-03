// The Synth filter at its extremes, measured on the real filter class: the level of a sine at the cutoff for each mode. One ctest per group (argv[1]).
#include "../src/dsp/synth_filter.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace dsp = daw::audio_core::dsp;

namespace {

int failures = 0;

void check(bool ok, const char *what, double measured) {
  std::printf("  [%s] %s: %.6g\n", ok ? "pass" : "FAIL", what, measured);
  if (!ok) ++failures;
}

// Peak of a settled sine through the filter divided by the sine's size. The sine is small enough to stay inside the filter's linear range.
double gainAt(dsp::SvfMode mode, double resonance, double sineHz) {
  constexpr double kPi = 3.14159265358979323846;
  constexpr double rate = 48000.0;
  constexpr double amplitude = 0.01;
  dsp::SynthFilter filter;
  filter.configure({.mode = mode, .cutoffHz = 1000.0, .resonance = resonance}, rate);
  double peak = 0.0;
  for (int n = 0; n < 96000; ++n) {
    const float y = filter.process(static_cast<float>(amplitude * std::sin(2.0 * kPi * sineHz / rate * n)));
    if (n > 48000) peak = std::max(peak, static_cast<double>(std::fabs(y)));
  }
  return peak / amplitude;
}

// At 100% Resonance the band-pass is a narrow peak at the cutoff, as the low-pass and high-pass are, not silence.
void band_pass_sounds_at_full_resonance() {
  const double low = gainAt(dsp::SvfMode::LowPass, 1.0, 1000.0);
  const double band = gainAt(dsp::SvfMode::BandPass, 1.0, 1000.0);
  const double high = gainAt(dsp::SvfMode::HighPass, 1.0, 1000.0);
  std::printf("  at 100%% Resonance, level at the cutoff: low-pass %.4f, band-pass %.4f, high-pass %.4f\n", low, band, high);
  check(band > 0.5, "band-pass level at the cutoff is audible", band);
  check(gainAt(dsp::SvfMode::BandPass, 1.0, 1100.0) < 0.5 * band, "and it is narrow: a tenth above the cutoff is under half", gainAt(dsp::SvfMode::BandPass, 1.0, 1100.0));
  check(gainAt(dsp::SvfMode::BandPass, 0.5, 1000.0) > 0.99, "below the floor the peak is still unity", gainAt(dsp::SvfMode::BandPass, 0.5, 1000.0));
}

// A resonant low-pass at 200 Hz, a high-pass at 2 kHz, a loud sine at 200 Hz. The high-pass takes the sine down about 40 dB before the main filter,
// so the main filter's resonance stays inside its linear range. If the main filter comes first, it builds a peak the high-pass would have removed,
// the limit on its memory bends it, and the harmonics that makes pass the high-pass. The sound is measured as the part of the loud output that a
// scaled-up quiet run (which stays linear in either order) does not explain.
double nonlinearShare(double loudAmplitude) {
  constexpr double kPi = 3.14159265358979323846;
  constexpr double rate = 48000.0;
  constexpr double quiet = 0.0001;
  const dsp::SynthFilterSettings settings{.mode = dsp::SvfMode::LowPass, .cutoffHz = 200.0, .resonance = 0.9, .highpassHz = 2000.0};
  dsp::SynthFilter loud;
  dsp::SynthFilter small;
  loud.configure(settings, rate);
  small.configure(settings, rate);
  double residual = 0.0;
  double linear = 0.0;
  for (int n = 0; n < 96000; ++n) {
    const double phase = std::sin(2.0 * kPi * 200.0 / rate * n);
    const double y = loud.process(static_cast<float>(loudAmplitude * phase));
    const double expected = small.process(static_cast<float>(quiet * phase)) * (loudAmplitude / quiet);
    if (n < 48000) continue;
    residual += (y - expected) * (y - expected);
    linear += expected * expected;
  }
  return std::sqrt(residual / linear);
}

void highpass_runs_before_the_main_filter() {
  const double share = nonlinearShare(1.0);
  check(share < 0.01, "a resonant low-pass behind a high-pass stays linear: the part of the output a quiet run does not explain", share);
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  if (std::strcmp(group, "bandpass") == 0) {
    band_pass_sounds_at_full_resonance();
  } else if (std::strcmp(group, "order") == 0) {
    highpass_runs_before_the_main_filter();
  } else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
