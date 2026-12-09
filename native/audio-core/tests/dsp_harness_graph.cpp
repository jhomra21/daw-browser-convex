// DSP harness groups that drive an effect through the whole core: bypass toggles, block-size invariance, sample rates and silence.
#include "dsp_harness_rig.h"

#include <chrono>
#include <cstring>

namespace harness {
namespace {

// The toggle lands on a block boundary, as a host's does. Dry is the input delayed by the declared latency, so a bypassed effect
// stays in step with the others in the chain (PDC) and the 10 ms fade passes between two aligned signals.
void bypass_effect(const char *name, double hz) {
  constexpr uint32_t kRate = 48000;
  constexpr size_t kFrames = 9600;
  constexpr uint32_t kToggle = 4800;
  constexpr size_t kFade = (kRate + 50) / 100;
  const std::vector<float> input = sine(hz, kRate, 0.5, kFrames);
  const HarnessEffectState &effect = effect_named(name);
  Rig wet_rig(effect, kRate);
  Rig dry_rig(effect, kRate, {}, {}, true);
  Rig toggled_rig(effect, kRate);
  const uint32_t latency = wet_rig.latency();
  const Planar wet = render(wet_rig, input, input, 128);
  const Planar dry = render(dry_rig, input, input, 128);
  const Planar toggled = render(toggled_rig, input, input, 128, {}, {{kToggle, true}});
  char label[96];

  // Settled bypass is the input, late by the declared latency.
  double aligned = 0.0;
  for (size_t n = 2000; n < kFrames; ++n) aligned = std::max(aligned, std::fabs(static_cast<double>(dry.left[n]) - static_cast<double>(input[n - latency])));
  std::snprintf(label, sizeof(label), "%s %.0f Hz bypassed output vs input delayed by %u frames (max abs)", name, hz, latency);
  expect(aligned <= 0.001, label, aligned);

  // The toggle is the linear fade between the two settled signals.
  double residual = 0.0;
  for (size_t n = kToggle; n < kFrames; ++n) {
    const double g = std::min(1.0, static_cast<double>(n - kToggle + 1) / static_cast<double>(kFade));
    const double ideal = static_cast<double>(wet.left[n]) + (static_cast<double>(dry.left[n]) - static_cast<double>(wet.left[n])) * g;
    residual = std::max(residual, std::fabs(static_cast<double>(toggled.left[n]) - ideal));
  }
  std::snprintf(label, sizeof(label), "%s %.0f Hz toggle vs ideal fade (max abs)", name, hz);
  expect(residual <= 0.001, label, residual);

  const double steady = std::max(max_step(wet.left, 2000, kToggle - 100), max_step(dry.left, 2000, kFrames));
  const double step = max_step(toggled.left, kToggle - 1, kToggle + 2 * kFade);
  std::snprintf(label, sizeof(label), "%s %.0f Hz toggle max step over 1.5x steady (%.5f)", name, hz, steady);
  expect(step <= 1.5 * steady, label, step);
}

void bypass() {
  for (const char *name : {"saturator", "eq", "autofilter", "limiter", "compressor"}) {
    for (const double hz : {1000.0, 12000.0}) bypass_effect(name, hz);
  }
}

// Whatever the host's buffer size, the same input and automation give the same output: the block is only how the work is cut.
void blocks() {
  constexpr size_t kFrames = 16384;
  const std::vector<float> left = noise(11, 0.25, kFrames);
  const std::vector<float> right = noise(12, 0.25, kFrames);
  for (const HarnessEffectState &effect : kHarnessEffectStates) {
    const Sweep &sweep = sweep_of(effect.name);
    const std::vector<Event> events = staircase(sweep, kFrames);
    Rig reference_rig(effect, 48000, {sweep.target});
    const Planar reference = render(reference_rig, left, right, 128, events);
    double worst = 0.0;
    uint32_t worst_block = 0;
    for (const uint32_t block : {1U, 7U, 61U, 127U, 509U, 1021U}) {
      Rig rig(effect, 48000, {sweep.target});
      const Planar other = render(rig, left, right, block, events);
      const double difference = std::max(max_difference(reference.left, other.left, 0, kFrames), max_difference(reference.right, other.right, 0, kFrames));
      if (difference > worst) {
        worst = difference;
        worst_block = block;
      }
    }
    char label[96];
    std::snprintf(label, sizeof(label), "%s block sizes vs 128, worst (block %u) max abs", effect.name, worst_block);
    expect(worst <= 1.0e-6, label, worst);
    // The automation has to be audible, or a block size could not disturb it.
    Rig still_rig(effect, 48000, {sweep.target});
    const Planar still = render(still_rig, left, right, 128);
    std::snprintf(label, sizeof(label), "%s automation changes the output (max abs against none)", effect.name);
    expect(std::max(max_difference(reference.left, still.left, 0, kFrames), max_difference(reference.right, still.right, 0, kFrames)) > 1.0e-4, label,
      std::max(max_difference(reference.left, still.left, 0, kFrames), max_difference(reference.right, still.right, 0, kFrames)));
  }
}

// Impulses, a full-scale square, subnormal noise and then silence, at every rate the product runs at.
void chaos() {
  for (const uint32_t rate : {44100U, 48000U, 96000U, 192000U}) {
    const size_t stage = rate / 5;
    std::vector<float> left(4 * stage + rate * 2), right(left.size());
    for (size_t n = 0; n < stage; ++n) {
      left[n] = n % 997 == 0 ? 1.0F : 0.0F;
      right[n] = n % 1013 == 0 ? -1.0F : 0.0F;
    }
    for (size_t n = 0; n < stage; ++n) left[stage + n] = right[stage + n] = std::fmod(static_cast<double>(n) * 440.0 / rate, 1.0) < 0.5 ? 1.0F : -1.0F;
    Noise tiny(5);
    for (size_t n = 0; n < stage; ++n) {
      left[2 * stage + n] = static_cast<float>(tiny.next(1.0)) * 1.0e-40F;
      right[2 * stage + n] = static_cast<float>(tiny.next(1.0)) * 1.0e-40F;
    }
    for (const HarnessEffectState &effect : kHarnessEffectStates) {
      Rig rig(effect, rate);
      const Planar out = render(rig, left, right, 256);
      char label[96];
      std::snprintf(label, sizeof(label), "%s %u Hz finite output after impulses, square, subnormals and silence (largest |y|)", effect.name, rate);
      const bool finite = all_finite(out.left) && all_finite(out.right);
      double largest = 0.0;
      if (finite) for (size_t n = 0; n < left.size(); ++n) largest = std::max({largest, std::fabs(static_cast<double>(out.left[n])), std::fabs(static_cast<double>(out.right[n]))});
      expect(finite, label, largest);
    }
  }
}

// Silent input right after a loud passage must cost no more than the loud passage: a state that decays into the subnormal range
// slows the CPU down on hardware that does not flush it.
void silence_bench() {
  constexpr uint32_t kRate = 48000;
  constexpr size_t kLoud = kRate;
  constexpr size_t kSilent = 10 * kRate;
  constexpr uint32_t kBlock = 128;
  const std::vector<float> loud_left = noise(21, 0.25, kLoud);
  const std::vector<float> loud_right = noise(22, 0.25, kLoud);
  const std::vector<float> quiet(kSilent, 0.0F);
  for (const HarnessEffectState &effect : kHarnessEffectStates) {
    Rig rig(effect, kRate);
    const auto timed = [&](const std::vector<float> &left, const std::vector<float> &right) {
      const auto started = std::chrono::steady_clock::now();
      render(rig, left, right, kBlock);
      return std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - started).count() / static_cast<double>(left.size());
    };
    // The best of three rounds of a loud second and ten silent ones, so that a busy machine does not decide the ratio.
    double loud = 1.0e30, silent = 1.0e30;
    for (int round = 0; round < 3; ++round) {
      loud = std::min(loud, timed(loud_left, loud_right));
      silent = std::min(silent, timed(quiet, quiet));
    }
    char label[96];
    std::snprintf(label, sizeof(label), "%s silence cost / loud cost (loud %.1f ns per frame)", effect.name, loud);
    expect(silent <= 1.2 * loud, label, silent / loud);
  }
}

// A tone that decays from 1e-30 to 1e-45 (the subnormal range of a float starts at 1.2e-38) goes through every effect. Without
// flush-to-zero around the render, anything that passes or scales the input hands subnormals to the caller, and any recursive state
// that decays into the range slows the CPU where it does not flush them on its own. A hardware flush leaves none in the output.
void denormal() {
  constexpr uint32_t kRate = 48000;
  constexpr size_t kFrames = 48000;
  std::vector<float> input(kFrames);
  for (size_t n = 0; n < kFrames; ++n) {
    input[n] = static_cast<float>(1.0e-30 * std::pow(10.0, -15.0 * static_cast<double>(n) / kFrames) * std::sin(2.0 * kPi * 1000.0 * static_cast<double>(n) / kRate));
  }
  for (const HarnessEffectState &effect : kHarnessEffectStates) {
    Rig rig(effect, kRate);
    const Planar out = render(rig, input, input, 128);
    size_t subnormal = 0;
    for (size_t n = 0; n < kFrames; ++n) {
      subnormal += std::fpclassify(out.left[n]) == FP_SUBNORMAL;
      subnormal += std::fpclassify(out.right[n]) == FP_SUBNORMAL;
    }
    char label[96];
    std::snprintf(label, sizeof(label), "%s subnormal samples in the output of a tone decaying through the subnormal range", effect.name);
    expect(subnormal == 0, label, static_cast<double>(subnormal));
  }
}
// A peaking band swept across the spectrum by automation (a new value every 8 frames) while a quiet 800 Hz tone plays: the band only
// changes the tone's level, so what shows above 4 kHz (eighth-order high-pass) is the filter's own transient (the guide's click detector). The EQ's
// direct-form biquads are smoothed rather than zero-delay-feedback (audit item 10), so this gate is a regression pin at the level
// measured on launch-fixes-2 (-69.1 dBFS), not the -100 dBFS a ZDF filter would give.
void eq_sweep() {
  constexpr uint32_t kRate = 48000;
  constexpr size_t kFrames = 96000;
  const HarnessEffectState &effect = effect_named("eq");
  const std::vector<float> input = sine(800.0, kRate, 0.25, kFrames);
  std::vector<Event> events;
  for (size_t frame = 0; frame < kFrames; frame += 8) {
    const double sweep = 0.5 + 0.5 * std::sin(2.0 * kPi * 7.0 * static_cast<double>(frame) / kRate);
    events.push_back({static_cast<uint32_t>(frame), sweep_of("eq").target, static_cast<float>(200.0 * std::pow(40.0, sweep))});
  }
  Rig rig(effect, kRate, {sweep_of("eq").target});
  const Planar out = render(rig, input, input, 128, events);
  const std::vector<double> left(out.left.begin(), out.left.end());
  const std::vector<double> high = highpass(left, 4000.0, kRate, 4);
  double residual = 0.0;
  for (size_t n = 4800; n < kFrames; ++n) residual = std::max(residual, std::fabs(high[n]));
  expect(all_finite(out.left), "eq band sweep stays finite", 0.0);
  expect(to_db(residual) <= -60.0, "eq band sweep: output above 4 kHz (peak dBFS, <= -60)", to_db(residual));
}

}  // namespace

int run_graph_group(const char *group) {
  if (std::strcmp(group, "bypass") == 0) bypass();
  else if (std::strcmp(group, "eq-sweep") == 0) eq_sweep();
  else if (std::strcmp(group, "blocks") == 0) blocks();
  else if (std::strcmp(group, "chaos") == 0) chaos();
  else if (std::strcmp(group, "silence-bench") == 0) silence_bench();
  else if (std::strcmp(group, "denormal") == 0) denormal();
  else return -1;
  return failures;
}

}  // namespace harness
