// Re-Pitch playback of a sample source (playback_rate on the source event): the source is read at playback_rate times the asset's own
// rate, so a click at asset frame F sounds at output frame F / playback_rate and the source ends at source_frame_count / playback_rate.
// One ctest per group (argv[1]), through the public C API.
#include "daw/audio_core.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

namespace {

constexpr uint32_t kSessionRate = 48000;
constexpr double kPi = 3.14159265358979323846;
int failures = 0;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.9f, expected %.9f)\n", what, actual, expected);
}

void expect_result(daw_audio_core_result actual, daw_audio_core_result expected, const char *what) {
  check(actual == expected, what, actual, expected);
}

struct Rig {
  daw_audio_core_handle core = 0;
  daw_audio_asset_handle asset = 0;
  // The core reads the asset through these, so they live as long as it does.
  const std::vector<float> samples;
  const float *planes[1];
  uint64_t asset_frames = 0;
  uint32_t sequence = 0;

  Rig(std::vector<float> asset_samples, uint32_t asset_rate)
    : samples(std::move(asset_samples)), planes{samples.data()}, asset_frames(samples.size()) {
    const daw_audio_core_config config{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 512, .max_channels = 2, .max_assets = 1,
      .sample_rate_hz = kSessionRate,
    };
    expect_result(daw_audio_core_create(&config, &core), DAW_AUDIO_CORE_OK, "create the core");
    const daw_audio_core_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1};
    expect_result(daw_audio_core_prepare(core, &request), DAW_AUDIO_CORE_OK, "prepare");
    expect_result(daw_audio_core_publish(core, 1), DAW_AUDIO_CORE_OK, "publish");
    const daw_audio_asset_descriptor descriptor{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = samples.size() * sizeof(float),
      .content_hash_prefix = 0, .frame_count = static_cast<uint32_t>(samples.size()), .sample_rate_hz = asset_rate,
      .channel_count = 1, .planes = planes,
    };
    expect_result(daw_audio_core_create_asset(core, &descriptor, &asset), DAW_AUDIO_CORE_OK, "create the asset");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1, .frame = 0};
    expect_result(daw_audio_core_set_transport(core, &transport), DAW_AUDIO_CORE_OK, "start the transport");
  }
  ~Rig() { daw_audio_core_destroy(core); }

  daw_audio_sample_source_event source(int64_t stop_frame, uint64_t offset, uint64_t count, double rate) {
    return {
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .epoch = 1, .sequence = ++sequence, .asset = asset,
      .start_frame = 0, .stop_frame = stop_frame, .source_offset_frame = offset, .source_frame_count = count,
      .gain = 1.0F, .fade_out_start_frame = stop_frame, .fade_out_end_frame = stop_frame, .playback_rate = rate,
    };
  }

  std::vector<float> render(uint32_t frames) {
    std::vector<float> left(frames), right(frames);
    for (uint32_t done = 0; done < frames;) {
      const uint32_t count = std::min<uint32_t>(512, frames - done);
      float *outputs[]{left.data() + done, right.data() + done};
      const daw_audio_core_process_block block{
        .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = count, .channel_count = 2, .outputs = outputs,
      };
      expect_result(daw_audio_core_process(core, &block), DAW_AUDIO_CORE_OK, "process a block");
      done += count;
    }
    return left;
  }
};

// A click at frame 120 lands at 120 / rate, and nowhere else.
void click() {
  for (const double rate : {0.5, 0.75, 1.25, 2.0}) {
    std::vector<float> samples(1000, 0.0F);
    samples[120] = 1.0F;
    Rig rig(samples, kSessionRate);
    const auto event = rig.source(5000, 0, 1000, rate);
    expect_result(daw_audio_core_schedule_sample_source(rig.core, &event), DAW_AUDIO_CORE_OK, "schedule");
    const auto out = rig.render(2200);
    const auto peak = static_cast<uint32_t>(std::max_element(out.begin(), out.end()) - out.begin());
    check(peak == static_cast<uint32_t>(120.0 / rate), "the click lands at frame / rate", peak, 120.0 / rate);
    // The kernel passes a click at a whole source position whole when it reads slower than real time and at 1 / step of its
    // level when faster (the cutoff drops to the new Nyquist, so the click spreads over the wider kernel).
    const double expected = std::min(1.0, 1.0 / rate);
    check(std::abs(out[peak] - expected) < 1.0e-5, "the click keeps its level, over the step when faster than real time", out[peak], expected);
  }
}

// The source ends after source_frame_count / rate output frames.
void end() {
  for (const double rate : {0.5, 0.75, 1.25, 2.0}) {
    Rig rig(std::vector<float>(1000, 0.5F), kSessionRate);
    const auto event = rig.source(5000, 0, 1000, rate);
    expect_result(daw_audio_core_schedule_sample_source(rig.core, &event), DAW_AUDIO_CORE_OK, "schedule");
    const auto out = rig.render(2200);
    const auto expected = static_cast<uint32_t>(std::ceil(1000.0 / rate));
    const auto last = static_cast<uint32_t>(std::find_if(out.rbegin(), out.rend(), [](float value) { return value != 0.0F; }) - out.rbegin());
    check(out.size() - last == expected, "the source ends at count / rate", static_cast<double>(out.size() - last), expected);
  }
}

// The read position per output frame is rate * asset rate / session rate.
void mixed_rate() {
  struct Case { uint32_t asset_rate; double rate; };
  for (const auto [asset_rate, rate] : {Case{44100, 1.5}, Case{96000, 0.5}, Case{48000, 0.8}, Case{22050, 2.0}}) {
    std::vector<float> ramp(4000);
    for (uint32_t frame = 0; frame < ramp.size(); ++frame) ramp[frame] = static_cast<float>(frame) * 0.001F;
    Rig rig(ramp, asset_rate);
    const double step = rate * asset_rate / kSessionRate;
    const auto frames = static_cast<uint32_t>(3989.0 / step);
    const auto event = rig.source(frames, 10, 3990, rate);
    expect_result(daw_audio_core_schedule_sample_source(rig.core, &event), DAW_AUDIO_CORE_OK, "schedule");
    const auto out = rig.render(frames);
    double worst = 0.0;
    // Beyond the ramp's last frame the kernel reads silence: only positions a kernel (at most 16 * step frames) from it count.
    for (uint32_t frame = 0; 10.0 + frame * step + 17.0 * std::max(1.0, step) < 4000.0; ++frame) {
      worst = std::max(worst, std::abs(static_cast<double>(out[frame]) - (10.0 + frame * step) * 0.001));
    }
    check(worst < 2.0e-5, "the read position advances by rate * asset rate / session rate", worst, 0.0);
  }
}

// A source swapped out while the transport runs fades over 6 ms (288 frames) and holds its last readable sample if its data
// ends inside the fade; at rate 2 that sample is output frame 199 of 200, not 399.
void seam() {
  std::vector<float> ramp(2000);
  for (uint32_t frame = 0; frame < ramp.size(); ++frame) ramp[frame] = static_cast<float>(frame) * 0.001F;
  Rig rig(ramp, kSessionRate);
  const auto event = rig.source(1000, 100, 400, 2.0);
  expect_result(daw_audio_core_schedule_sample_source(rig.core, &event), DAW_AUDIO_CORE_OK, "schedule");
  auto out = rig.render(150);
  expect_result(daw_audio_core_replace_sample_sources(rig.core, 1, 1, nullptr, 0), DAW_AUDIO_CORE_OK, "replace with no sources");
  const auto tail = rig.render(400);
  out.insert(out.end(), tail.begin(), tail.end());
  double worst = 0.0;
  for (uint32_t frame = 0; frame < out.size(); ++frame) {
    const double held = 0.1 + 0.002 * std::min<uint32_t>(frame, 199);
    const double fade = frame < 150 ? 1.0 : std::max(0.0, 1.0 - (frame - 150.0) / 288.0);
    worst = std::max(worst, std::abs(static_cast<double>(out[frame]) - held * fade));
  }
  check(worst < 1.0e-4, "the fading tail reads at the playback rate and holds the last readable sample", worst, 0.0);
}

void invalid_rates(const char *what, auto &&accept) {
  const double bad[]{0.0, -1.0, 0.01, 17.0, std::numeric_limits<double>::quiet_NaN(), std::numeric_limits<double>::infinity()};
  for (const double rate : bad) check(accept(rate) == DAW_AUDIO_CORE_INVALID_ARGUMENT, what, rate, 0.0);
  for (const double rate : {0.0625, 1.0, 16.0}) check(accept(rate) == DAW_AUDIO_CORE_OK, what, rate, 1.0);
}

void validation() {
  const auto build = [] { return Rig(std::vector<float>(1000, 0.5F), kSessionRate); };
  invalid_rates("schedule_sample_source validates playback_rate", [&](double rate) {
    auto rig = build();
    const auto event = rig.source(1000, 0, 1000, rate);
    return daw_audio_core_schedule_sample_source(rig.core, &event);
  });
  invalid_rates("replace_sample_sources validates playback_rate", [&](double rate) {
    auto rig = build();
    const daw_audio_sample_source_replacement_event event{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .kind = 0, .epoch = 1, .sequence = 1, .asset = rig.asset,
      .start_frame = 0, .stop_frame = 1000, .source_frame_count = 1000, .gain = 1.0F, .playback_rate = rate,
    };
    return daw_audio_core_replace_sample_sources(rig.core, 1, 1, &event, 1);
  });
}

// A sine tone read at a ratio: its error against the sine at the ratio's pitch, in dB relative to the tone, away from the two
// ends of the asset where the kernel reads past it (the resampler's own gates are in resampler_test.cpp).
void quality() {
  for (const double hertz : {1000.0, 5000.0}) {
    std::vector<float> tone(48000);
    for (uint32_t frame = 0; frame < tone.size(); ++frame) tone[frame] = static_cast<float>(std::sin(2.0 * kPi * hertz * frame / kSessionRate));
    for (const double rate : {0.5, 0.75, 1.25, 1.5, 2.0}) {
      Rig rig(tone, kSessionRate);
      const auto frames = static_cast<uint32_t>(47990.0 / rate);
      const auto event = rig.source(frames, 0, 47990, rate);
      expect_result(daw_audio_core_schedule_sample_source(rig.core, &event), DAW_AUDIO_CORE_OK, "schedule");
      const auto out = rig.render(frames);
      double error = 0.0, signal = 0.0;
      for (uint32_t frame = 64; frame + 64 < frames; ++frame) {
        const double ideal = std::sin(2.0 * kPi * hertz * rate * frame / kSessionRate);
        error += (out[frame] - ideal) * (out[frame] - ideal);
        signal += ideal * ideal;
      }
      const double snr = 10.0 * std::log10(signal / error);
      std::printf("quality tone=%.0f Hz rate=%.2f -> pitch %.0f Hz snr=%.1f dB\n", hertz, rate, hertz * rate, snr);
      check(snr > 90.0, "a tone read at a ratio stays within -90 dB of the ideal", snr, 90.0);
    }
  }
}

}  // namespace

int main(int argc, char **argv) {
  const std::string group = argc > 1 ? argv[1] : "";
  if (group == "click") click();
  else if (group == "end") end();
  else if (group == "mixed-rate") mixed_rate();
  else if (group == "seam") seam();
  else if (group == "validation") validation();
  else if (group == "quality") quality();
  else { std::fprintf(stderr, "unknown group '%s'\n", group.c_str()); return 2; }
  std::printf("%s: %s\n", group.c_str(), failures == 0 ? "PASS" : "FAIL");
  return failures == 0 ? 0 : 1;
}
