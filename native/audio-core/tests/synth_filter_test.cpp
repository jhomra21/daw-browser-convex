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

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  if (std::strcmp(group, "bandpass") == 0) {
    band_pass_sounds_at_full_resonance();
  } else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
