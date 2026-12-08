// The band-limited resampler of a sample source: a source read at a step other than 1 source frame per output frame (asset rate
// differs from the session rate, or playback_rate is not 1) is interpolated by a windowed sinc, with its cutoff scaled by 1/step
// when it reads faster than real time. One ctest per group (argv[1]), through the public C API.
#include "daw/audio_core.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <vector>

namespace {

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

// The source frames read per output frame, and the tones that are in the resampler's band at it. A tone is in the band when it is
// at most 0.4 of the effective sample rate: the asset's rate when the step is 1 or less, the asset's rate over the step above 1.
struct Case { const char *name; uint32_t session_rate; uint32_t asset_rate; double rate; };

double step_of(const Case &c) { return c.rate * c.asset_rate / c.session_rate; }
double band_edge_hz(const Case &c) { return 0.4 * c.asset_rate * std::min(1.0, 1.0 / step_of(c)); }

const Case kCases[]{
  {"0.5", 48000, 48000, 0.5},
  {"0.75", 48000, 48000, 0.75},
  {"44100/48000", 48000, 44100, 1.0},
  {"48000/44100", 44100, 48000, 1.0},
  {"1.25", 48000, 48000, 1.25},
  {"1.5", 48000, 48000, 1.5},
  {"2.0", 48000, 48000, 2.0},
};

struct Rig {
  daw_audio_core_handle core = 0;
  daw_audio_asset_handle asset = 0;
  // The core reads the asset through these, so they live as long as it does.
  std::vector<std::vector<float>> channels;
  std::vector<const float *> planes;
  uint32_t sequence = 0;
  uint32_t block_frames;

  Rig(std::vector<std::vector<float>> asset_channels, uint32_t asset_rate, uint32_t session_rate, uint32_t block = 512)
    : channels(std::move(asset_channels)), block_frames(block) {
    for (const auto &channel : channels) planes.push_back(channel.data());
    const daw_audio_core_config config{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = block, .max_channels = 2, .max_assets = 1,
      .sample_rate_hz = session_rate,
    };
    expect_result(daw_audio_core_create(&config, &core), DAW_AUDIO_CORE_OK, "create the core");
    const daw_audio_core_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1};
    expect_result(daw_audio_core_prepare(core, &request), DAW_AUDIO_CORE_OK, "prepare");
    expect_result(daw_audio_core_publish(core, 1), DAW_AUDIO_CORE_OK, "publish");
    const daw_audio_asset_descriptor descriptor{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1,
      .byte_length = channels[0].size() * channels.size() * sizeof(float), .content_hash_prefix = 0,
      .frame_count = static_cast<uint32_t>(channels[0].size()), .sample_rate_hz = asset_rate,
      .channel_count = static_cast<uint32_t>(channels.size()), .planes = planes.data(),
    };
    expect_result(daw_audio_core_create_asset(core, &descriptor, &asset), DAW_AUDIO_CORE_OK, "create the asset");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1, .frame = 0};
    expect_result(daw_audio_core_set_transport(core, &transport), DAW_AUDIO_CORE_OK, "start the transport");
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  daw_audio_sample_source_event source(int64_t stop_frame, uint64_t offset, uint64_t count, double rate, float gain = 1.0F) {
    return {
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .epoch = 1, .sequence = ++sequence, .asset = asset,
      .start_frame = 0, .stop_frame = stop_frame, .source_offset_frame = offset, .source_frame_count = count,
      .gain = gain, .fade_out_start_frame = stop_frame, .fade_out_end_frame = stop_frame, .playback_rate = rate,
    };
  }

  void schedule(const daw_audio_sample_source_event &event) {
    expect_result(daw_audio_core_schedule_sample_source(core, &event), DAW_AUDIO_CORE_OK, "schedule");
  }

  std::vector<float> render(uint32_t frames) {
    std::vector<float> left(frames), right(frames);
    for (uint32_t done = 0; done < frames;) {
      const uint32_t count = std::min<uint32_t>(block_frames, frames - done);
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

std::vector<float> tone(double hertz, uint32_t rate, uint32_t frames, double phase = 0.0) {
  std::vector<float> samples(frames);
  for (uint32_t frame = 0; frame < frames; ++frame) samples[frame] = static_cast<float>(0.8 * std::sin(2.0 * kPi * hertz * frame / rate + phase));
  return samples;
}

// The tone read at the case's step against the analytic resample of the same tone, in dB (signal over error), away from the ends
// of the asset where the kernel reads past it.
double snr_db(const Case &c, double hertz) {
  const uint32_t frames = c.asset_rate * 2;
  Rig rig({tone(hertz, c.asset_rate, frames)}, c.asset_rate, c.session_rate);
  const double step = step_of(c);
  const auto out_frames = static_cast<uint32_t>((frames - 1.0) / step);
  rig.schedule(rig.source(out_frames, 0, frames, c.rate));
  const auto out = rig.render(out_frames);
  double error = 0.0, signal = 0.0;
  for (uint32_t frame = 200; frame + 200 < out_frames; ++frame) {
    const double ideal = 0.8 * std::sin(2.0 * kPi * hertz * frame * step / c.asset_rate);
    error += (out[frame] - ideal) * (out[frame] - ideal);
    signal += ideal * ideal;
  }
  return 10.0 * std::log10(signal / error);
}

// At every step, the tones in the band (1, 5 and 12 kHz up to the band edge) are within -90 dB of the ideal resample.
void snr() {
  for (const Case &c : kCases) {
    for (const double hertz : {1000.0, 5000.0, 12000.0}) {
      if (hertz > band_edge_hz(c)) continue;
      const double snr = snr_db(c, hertz);
      std::printf("snr step=%s tone=%.0f Hz (band edge %.0f Hz) -> %.1f dB\n", c.name, hertz, band_edge_hz(c), snr);
      check(snr >= 90.0, "a tone in the band is within -90 dB of the ideal resample", snr, 90.0);
    }
  }
}

// Read faster than real time, a tone above the new Nyquist folds back into the band: it must come out at least 70 dB down.
void alias() {
  struct Fold { double rate; double hertz; };
  for (const auto [rate, hertz] : {Fold{2.0, 15000.0}, Fold{2.0, 20000.0}, Fold{1.5, 20000.0}, Fold{1.5, 22000.0}}) {
    const double folded = std::fabs(std::remainder(hertz * rate, 48000.0));
    Rig rig({tone(hertz, 48000, 96000)}, 48000, 48000);
    const auto out_frames = static_cast<uint32_t>(95999.0 / rate);
    rig.schedule(rig.source(out_frames, 0, 96000, rate));
    const auto out = rig.render(out_frames);
    double energy = 0.0;
    for (uint32_t frame = 200; frame + 200 < out_frames; ++frame) energy += static_cast<double>(out[frame]) * out[frame];
    const double level = 10.0 * std::log10(energy / (out_frames - 400.0) / (0.8 * 0.8 / 2.0));
    std::printf("alias step=%.1f tone=%.0f Hz folds to %.0f Hz -> %.1f dB\n", rate, hertz, folded, level);
    check(level <= -70.0, "a tone that folds back after the speed-up is attenuated by 70 dB", level, -70.0);
  }
}

// Rate 1.0 is not resampled at all: every output frame is the asset frame, bit for bit.
void bypass() {
  std::mt19937 random(7);
  std::uniform_real_distribution<float> noise(-1.0F, 1.0F);
  std::vector<float> samples(5000);
  for (float &sample : samples) sample = noise(random);
  Rig rig({samples, samples}, 48000, 48000);
  rig.schedule(rig.source(3000, 100, 3000, 1.0));
  const auto out = rig.render(3000);
  uint32_t different = 0;
  for (uint32_t frame = 0; frame < 3000; ++frame) different += out[frame] != samples[100 + frame] ? 1 : 0;
  check(different == 0, "rate 1.0 reproduces the asset frames exactly", different, 0.0);
}

daw_audio_sample_source_replacement_event replacement(const daw_audio_sample_source_event &event, uint32_t sequence) {
  return {
    .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .kind = 0, .epoch = 1, .sequence = sequence, .asset = event.asset,
    .start_frame = event.start_frame, .stop_frame = event.stop_frame, .source_offset_frame = event.source_offset_frame,
    .source_frame_count = event.source_frame_count, .gain = event.gain, .fade_in_start_frame = event.fade_in_start_frame,
    .fade_in_end_frame = event.fade_in_end_frame, .fade_out_start_frame = event.fade_out_start_frame,
    .fade_out_end_frame = event.fade_out_end_frame, .source_offset_fraction = event.source_offset_fraction,
    .playback_rate = event.playback_rate,
  };
}

// A swap at the seam keeps the wider kernel continuous: a source that stays plays on without a step, and one that goes fades over
// 6 ms (288 frames) reading what it would have read, including the asset frames past its region.
void seam() {
  constexpr double kRate = 1.5;
  const auto samples = tone(3000.0, 48000, 96000);
  Rig reference({samples}, 48000, 48000);
  reference.schedule(reference.source(40000, 0, 96000, kRate));
  const auto expected = reference.render(2000);

  {
    Rig kept({samples}, 48000, 48000);
    const auto event = kept.source(40000, 0, 96000, kRate);
    kept.schedule(event);
    auto out = kept.render(700);
    const auto same = replacement(event, 1);
    expect_result(daw_audio_core_replace_sample_sources(kept.core, 1, 1, &same, 1), DAW_AUDIO_CORE_OK, "replace with the same source");
    const auto rest = kept.render(1300);
    out.insert(out.end(), rest.begin(), rest.end());
    uint32_t different = 0;
    for (uint32_t frame = 0; frame < 2000; ++frame) different += out[frame] != expected[frame] ? 1 : 0;
    check(different == 0, "a source that stays across the seam plays on exactly", different, 0.0);
  }

  const auto fading = [&](uint64_t count, uint32_t last_readable) {
    Rig removed({samples}, 48000, 48000);
    removed.schedule(removed.source(40000, 0, count, kRate));
    auto out = removed.render(700);
    expect_result(daw_audio_core_replace_sample_sources(removed.core, 1, 1, nullptr, 0), DAW_AUDIO_CORE_OK, "replace with no sources");
    const auto tail = removed.render(500);
    out.insert(out.end(), tail.begin(), tail.end());
    double worst = 0.0;
    for (uint32_t frame = 0; frame < out.size(); ++frame) {
      const double fade = frame < 700 ? 1.0 : std::max(0.0, 1.0 - (frame - 700.0) / 288.0);
      worst = std::max(worst, std::abs(static_cast<double>(out[frame]) - expected[std::min(frame, last_readable)] * fade));
    }
    return worst;
  };
  check(fading(96000, 1999) < 1.0e-6, "a fading source reads what it would have read", fading(96000, 1999), 0.0);
  // The region ends at output frame 799 (1200 / 1.5), inside the fade: the tail holds that frame's read.
  check(fading(1200, 799) < 1.0e-6, "a fading source whose region ends inside the fade holds its last readable read", fading(1200, 799), 0.0);
}

struct PagedRig {
  daw_audio_core_handle core = 0;
  daw_audio_asset_handle asset = 0;
  uint32_t page_frames;
  std::vector<float> samples;

  PagedRig(std::vector<float> asset_samples, uint32_t page) : page_frames(page), samples(std::move(asset_samples)) {
    const daw_audio_core_config config{
      .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 512, .max_channels = 2, .max_assets = 1,
      .sample_rate_hz = 48000,
    };
    expect_result(daw_audio_core_create(&config, &core), DAW_AUDIO_CORE_OK, "create the core");
    const daw_audio_core_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1};
    expect_result(daw_audio_core_prepare(core, &request), DAW_AUDIO_CORE_OK, "prepare");
    expect_result(daw_audio_core_publish(core, 1), DAW_AUDIO_CORE_OK, "publish");
    const uint32_t pages = (static_cast<uint32_t>(samples.size()) + page - 1) / page;
    const daw_audio_paged_asset_config paged{
      .abi_version = DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION, .page_frames = page, .slot_count = pages, .max_channels = 1,
    };
    expect_result(daw_audio_core_configure_paged_assets(core, &paged), DAW_AUDIO_CORE_OK, "configure paged assets");
    const daw_audio_paged_asset_descriptor descriptor{
      .abi_version = DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION, .revision = 1, .byte_length = samples.size() * sizeof(float),
      .content_hash_prefix = 0, .frame_count = static_cast<uint32_t>(samples.size()), .sample_rate_hz = 48000, .channel_count = 1,
    };
    expect_result(daw_audio_core_create_paged_asset(core, &descriptor, &asset), DAW_AUDIO_CORE_OK, "create the paged asset");
    for (uint32_t index = 0; index < pages; ++index) {
      const float *planes[]{samples.data() + static_cast<size_t>(index) * page};
      const daw_audio_paged_asset_page_write write{
        .abi_version = DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION, .asset = asset, .page_index = index,
        .valid_frames = std::min<uint32_t>(page, static_cast<uint32_t>(samples.size()) - index * page), .channel_count = 1,
        .planes = planes,
      };
      expect_result(daw_audio_core_write_paged_asset_page(core, &write), DAW_AUDIO_CORE_OK, "write a page");
    }
    const daw_audio_transport_state transport{.epoch = 1, .running = 1, .frame = 0};
    expect_result(daw_audio_core_set_transport(core, &transport), DAW_AUDIO_CORE_OK, "start the transport");
  }
  ~PagedRig() { daw_audio_core_destroy(core); }
  PagedRig(const PagedRig &) = delete;
  PagedRig &operator=(const PagedRig &) = delete;

  // The host prepares the pages the source reads and the margin of the kernel on both sides.
  std::vector<float> play(uint64_t offset, uint64_t count, double rate, uint64_t margin, uint32_t frames) {
    const uint64_t start = offset > margin ? offset - margin : 0;
    const uint64_t end = std::min<uint64_t>(samples.size(), offset + count + margin);
    const daw_audio_paged_asset_prepare_request request{
      .abi_version = DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION, .asset = asset, .source_offset_frame = start,
      .source_frame_count = end - start, .interpolation_guard_frames = 0,
    };
    daw_audio_paged_preparation_handle preparation = 0;
    uint64_t missing = 0;
    expect_result(daw_audio_core_prepare_paged_asset(core, &request, &preparation, &missing), DAW_AUDIO_CORE_OK, "prepare the range");
    const daw_audio_paged_sample_source_event event{
      .abi_version = DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION, .epoch = 1, .sequence = 1, .preparation = preparation,
      .start_frame = 0, .stop_frame = frames, .source_offset_frame = offset, .source_frame_count = count, .gain = 1.0F,
      .fade_out_start_frame = frames, .fade_out_end_frame = frames, .playback_rate = rate,
    };
    expect_result(daw_audio_core_schedule_prepared_sample_source(core, &event), DAW_AUDIO_CORE_OK, "schedule the paged source");
    std::vector<float> left(frames), right(frames);
    for (uint32_t done = 0; done < frames; done += 512) {
      const uint32_t block_frames = std::min<uint32_t>(512, frames - done);
      float *outputs[]{left.data() + done, right.data() + done};
      const daw_audio_core_process_block block{
        .abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = block_frames, .channel_count = 2, .outputs = outputs,
      };
      expect_result(daw_audio_core_process(core, &block), DAW_AUDIO_CORE_OK, "process a block");
    }
    return left;
  }
};

// A kernel that crosses a page boundary, or reaches past the prepared range into its margin, reads the same frames as an asset
// that is not paged. The margin is what the host prepares beyond the region: the kernel's half width at the widest step.
void paged() {
  constexpr uint64_t kMargin = 48;
  const auto samples = tone(2500.0, 48000, 6000);
  for (const double rate : {0.75, 1.5}) {
    Rig eager({samples}, 48000, 48000);
    const uint64_t offset = 512, count = 4096;
    const auto frames = static_cast<uint32_t>(count / rate - 2.0);
    eager.schedule(eager.source(frames, offset, count, rate));
    const auto expected = eager.render(frames);
    PagedRig margined(samples, 256);
    const auto got = margined.play(offset, count, rate, kMargin, frames);
    uint32_t different = 0;
    for (uint32_t frame = 0; frame < frames; ++frame) different += got[frame] != expected[frame] ? 1 : 0;
    check(different == 0, "a paged source with its margin prepared reads what an eager asset reads", different, 0.0);

    PagedRig bare(samples, 256);
    const auto without = bare.play(offset, count, rate, 0, frames);
    uint32_t edges = 0;
    for (uint32_t frame = 0; frame < frames; ++frame) edges += without[frame] != expected[frame] ? 1 : 0;
    check(edges > 0, "without the margin the kernel misses the frames beside the region", edges, 1.0);
  }
}

// 64 stereo voices for 10 s of output at 48 kHz in 128-frame blocks, at four steps: seconds to render, for the CPU gate.
double render_voices(uint32_t asset_rate, double rate, float fraction) {
  const auto asset_frames = static_cast<uint32_t>(asset_rate * 10.0 * rate + 4096);
  std::mt19937 random(11);
  std::uniform_real_distribution<float> noise(-0.05F, 0.05F);
  std::vector<float> left(asset_frames), right(asset_frames);
  for (uint32_t frame = 0; frame < asset_frames; ++frame) {
    left[frame] = noise(random) + 0.1F * std::sin(0.05F * static_cast<float>(frame));
    right[frame] = noise(random) + 0.1F * std::sin(0.07F * static_cast<float>(frame));
  }
  Rig rig({left, right}, asset_rate, 48000, 128);
  constexpr uint32_t kFrames = 480000;
  for (uint32_t voice = 0; voice < 64; ++voice) {
    auto event = rig.source(kFrames, voice * 37, asset_frames - 4096 - voice * 37, rate, 0.01F);
    event.source_offset_fraction = fraction;
    rig.schedule(event);
  }
  const auto begin = std::chrono::steady_clock::now();
  const auto out = rig.render(kFrames);
  const auto seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - begin).count();
  check(std::isfinite(out[kFrames - 1]), "the render stays finite", out[kFrames - 1], 0.0);
  return seconds;
}

// The CPU gate: 64 stereo voices for 10 s of output at step 1.5 take under 1 s (10 percent of one core).
void bench() {
  struct Bench { const char *name; uint32_t asset_rate; double rate; float fraction; };
  double at_one_and_a_half = 0.0;
  for (const auto [name, asset_rate, rate, fraction] : {Bench{"1.0", 48000, 1.0, 0.0F}, Bench{"1.0+0.37", 48000, 1.0, 0.37F}, Bench{"44100/48000", 44100, 1.0, 0.0F}, Bench{"1.5", 48000, 1.5, 0.0F}, Bench{"2.0", 48000, 2.0, 0.0F}}) {
    double best = 1.0e9;
    for (int run = 0; run < 3; ++run) best = std::min(best, render_voices(asset_rate, rate, fraction));
    std::printf("bench step=%s -> %.3f s for 64 stereo voices x 10 s\n", name, best);
    if (rate == 1.5) at_one_and_a_half = best;
  }
  check(at_one_and_a_half < 1.0, "64 stereo voices for 10 s at step 1.5 render in under 1 s", at_one_and_a_half, 1.0);
}

}  // namespace

int main(int argc, char **argv) {
  const std::string group = argc > 1 ? argv[1] : "";
  if (group == "snr") snr();
  else if (group == "alias") alias();
  else if (group == "bypass") bypass();
  else if (group == "seam") seam();
  else if (group == "paged") paged();
  else if (group == "bench") bench();
  else { std::fprintf(stderr, "unknown group '%s'\n", group.c_str()); return 2; }
  std::printf("%s: %s\n", group.c_str(), failures == 0 ? "PASS" : "FAIL");
  return failures == 0 ? 0 : 1;
}
