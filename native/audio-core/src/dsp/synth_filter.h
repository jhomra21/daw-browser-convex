#pragma once

#include "svf.h"

#include <algorithm>
#include <cmath>

namespace daw::audio_core::dsp {

// The Synth's filter: a 12 dB Butterworth high-pass, then a zero-delay-feedback state-variable filter (svf.h) with damping k = 1 / Q.
// The high-pass comes first so a resonant main filter never builds, and limits, low end the high-pass removes.
//
// Resonance 0 to 1 sets k = sqrt(2) (1 - r)^2: Butterworth at 0, a peak of Q = 1 / k at the cutoff, no damping at 1, where the
// filter rings on its own (the limit on its memory keeps that bounded). The 24 dB type of a low-pass or high-pass is the two stages
// of a 4th-order Butterworth; Resonance damps the sharper one. A band-pass or notch is always 12 dB; the band-pass keeps Q 100 at most.
// A high-pass at 20 Hz or below is off. packages/shared/src/synth-filter.ts draws the same response; the two must change together.
struct SynthFilterSettings {
  SvfMode mode = SvfMode::LowPass;
  bool steep = false;
  double cutoffHz = 1000.0;
  double resonance = 0.0;
  double highpassHz = 20.0;
};

class SynthFilter {
 public:
  // The design is redone when the cutoff has moved by more than the tolerance (relative), or anything else changed.
  // The default is 0.01%, a sixth of a cent: a sweep is as smooth as one that redesigns on every sample, for a tan per cent of the samples.
  SynthFilter() = default;
  explicit SynthFilter(double redesignTolerance) : tolerance_(redesignTolerance) {}

  void reset() {
    main_[0].reset();
    main_[1].reset();
    highpass_.reset();
  }

  void configure(const SynthFilterSettings &settings, double sampleRateHz) {
    const bool unchanged = designed_ && settings.mode == settings_.mode && settings.steep == settings_.steep
      && settings.resonance == settings_.resonance && settings.highpassHz == settings_.highpassHz && sampleRateHz == sampleRateHz_
      && std::fabs(settings.cutoffHz - settings_.cutoffHz) <= tolerance_ * settings_.cutoffHz;
    if (unchanged) return;
    settings_ = settings;
    sampleRateHz_ = sampleRateHz;
    designed_ = true;
    const double damping = (1.0 - settings.resonance) * (1.0 - settings.resonance);
    const bool twoStage = settings.steep && (settings.mode == SvfMode::LowPass || settings.mode == SvfMode::HighPass);
    // designSvf takes Q: 1 / 0 is infinity, which is k = 0.
    const auto q = [](double k) { return 1.0 / k; };
    constexpr double kSqrt2 = 1.41421356237309504880;
    constexpr double kFirstStageK = 1.84775906502257351225;   // 2 sin(3 pi / 8)
    constexpr double kSecondStageK = 0.76536686473017954345;  // 2 sin(pi / 8)
    count_ = twoStage ? 2 : 1;
    // The band-pass has unity gain at the cutoff through k, so with no damping its output goes to nothing: its k stops at Q 100.
    const double mainK = settings.mode == SvfMode::BandPass ? std::max(kSqrt2 * damping, kBandPassMinK) : kSqrt2 * damping;
    designs_[0] = designSvf(settings.mode, settings.cutoffHz, sampleRateHz, twoStage ? q(kFirstStageK) : q(mainK));
    if (twoStage) designs_[1] = designSvf(settings.mode, settings.cutoffHz, sampleRateHz, q(kSecondStageK * damping));
    highpassOn_ = settings.highpassHz > 20.0;
    if (highpassOn_) highpass_design_ = designSvf(SvfMode::HighPass, settings.highpassHz, sampleRateHz, 1.0 / kSqrt2);
  }

  float process(float input) {
    double value = input;
    if (highpassOn_) {
      value = highpass_.process(value, highpass_design_);
      highpass_.limit(kKnee, kCeiling);
    }
    for (int stage = 0; stage < count_; ++stage) {
      value = main_[stage].process(value, designs_[stage]);
      main_[stage].limit(kKnee, kCeiling);
    }
    return static_cast<float>(value);
  }

 private:
  // About +12 dB over full scale before the memory starts to give, and never more than 6 in it.
  static constexpr double kBandPassMinK = 0.01;
  static constexpr double kKnee = 4.0;
  static constexpr double kCeiling = 6.0;

  double tolerance_ = 1.0e-4;
  SynthFilterSettings settings_{};
  double sampleRateHz_ = 0.0;
  bool designed_ = false;
  int count_ = 1;
  bool highpassOn_ = false;
  SvfCoefficients designs_[2]{};
  SvfCoefficients highpass_design_{};
  Svf<double> main_[2];
  Svf<double> highpass_;
};

}  // namespace daw::audio_core::dsp
