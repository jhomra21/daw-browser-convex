// CPU of 32 sounding sampler voices (looping zones, the default 20 kHz low-pass on every voice) through the public C API, per block size and
// interpolation (Normal is the linear read, Good and Best the 16 and 32 tap windowed sinc).
// Prints JSON: median, p95 and p99 of a process call and the share of the block's real time the median takes.
#include "daw/audio_core.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

namespace {

constexpr uint32_t kSampleRate = 48'000;
constexpr uint32_t kWarmupBlocks = 256;
constexpr uint32_t kMeasuredBlocks = 2'000;
constexpr uint32_t kVoices = 32;

void check(const char *operation, daw_audio_core_result result) {
  if (result == DAW_AUDIO_CORE_OK) return;
  std::cerr << operation << " failed with audio-core result " << result << '\n';
  std::exit(1);
}

struct Metrics {
  double median_us, p95_us, p99_us, budget_percent;
};

// `all_up_two_octaves` puts every voice at C6 over a C4 root: the widest kernel the sinc readers use (stretch 4).
Metrics measure(uint32_t frames, uint32_t playback_mode, uint32_t interpolation, bool all_up_two_octaves) {
  const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = frames, .max_channels = 2, .max_assets = 1,
    .sample_rate_hz = kSampleRate};
  daw_audio_core_handle core = 0;
  check("create", daw_audio_core_create(&config, &core));
  const daw_audio_graph_node_descriptor nodes[]{
    {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, .version = 1, .voice_capacity = kVoices}},
    {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
  };
  const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
  const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1,
    .nodes = nodes, .edges = &edge};
  check("prepare graph", daw_audio_core_prepare_graph(core, &request));
  std::vector<float> sample(4 * kSampleRate);
  for (uint32_t n = 0; n < sample.size(); ++n) {
    const double t = static_cast<double>(n) / kSampleRate;
    sample[n] = static_cast<float>(0.4 * std::sin(6.283185307179586 * 220 * t) + 0.3 * std::sin(6.283185307179586 * 733 * t));
  }
  const float *planes[]{sample.data()};
  const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = sample.size() * sizeof(float),
    .frame_count = static_cast<uint32_t>(sample.size()), .sample_rate_hz = kSampleRate, .channel_count = 1, .planes = planes};
  daw_audio_asset_handle asset = 0;
  check("asset", daw_audio_core_create_asset(core, &descriptor, &asset));
  const daw_audio_sampler_state state{.version = 1, .zone_count = 1, .amp_sustain = 1.0F, .amp_release_ms = 10.0F, .filter_enabled = 1,
    .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F,
    .interpolation = interpolation};
  const daw_audio_sample_zone zone{.asset = asset, .key_low = 0, .key_high = 127, .velocity_low = 1, .velocity_high = 127, .root_note = 60,
    .gain = 0.2F, .playback_mode = playback_mode, .start_frame = 0, .end_frame = static_cast<uint32_t>(sample.size()),
    .loop_start_frame = 24'000, .loop_end_frame = 120'000, .crossfade_frame_count = playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP ? 4'800U : 0U};
  check("configure sampler", daw_audio_core_configure_sampler(core, 1, &state, &zone));
  check("publish graph", daw_audio_core_publish(core, 1));
  const daw_audio_transport_state transport{.epoch = 1, .running = 1, .frame = 0};
  check("set transport", daw_audio_core_set_transport(core, &transport));
  std::vector<daw_audio_instrument_event> notes;
  for (uint32_t voice = 0; voice < kVoices; ++voice) {
    notes.push_back({.node_id = 1, .note_id = voice + 1, .sequence = voice + 1, .epoch = 1, .frame_offset = 0,
      .type = DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, .channel = 0, .note = all_up_two_octaves ? 84 : 36 + (voice * 3) % 60, .value = 0.8F});
  }
  std::vector<float> left(frames), right(frames);
  float *outputs[]{left.data(), right.data()};
  const daw_audio_core_process_block start{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = frames, .channel_count = 2, .outputs = outputs,
    .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = kVoices, .instrument_events = notes.data()};
  check("start held notes", daw_audio_core_process(core, &start));
  const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = frames, .channel_count = 2, .outputs = outputs,
    .graph_revision = 1, .transport_epoch = 1};
  for (uint32_t index = 0; index < kWarmupBlocks; ++index) check("warmup", daw_audio_core_process(core, &block));
  std::vector<double> timings;
  for (uint32_t index = 0; index < kMeasuredBlocks; ++index) {
    const auto before = std::chrono::steady_clock::now();
    check("measured render", daw_audio_core_process(core, &block));
    timings.push_back(std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - before).count());
  }
  std::sort(timings.begin(), timings.end());
  const auto percentile = [&timings](double p) { return timings[std::min(static_cast<size_t>(std::ceil(p * static_cast<double>(timings.size()))) - 1, timings.size() - 1)]; };
  const double budget_us = static_cast<double>(frames) * 1'000'000.0 / kSampleRate;
  daw_audio_core_destroy(core);
  return {percentile(0.5), percentile(0.95), percentile(0.99), percentile(0.5) * 100.0 / budget_us};
}

}  // namespace

int main(int argc, char **argv) {
  const bool all_up_two_octaves = argc > 1 && std::string(argv[1]) == "up";
  std::cout.precision(6);
  std::cout << "{\n  \"voices\":" << kVoices << ",\n  \"results\":[\n";
  bool first = true;
  for (const uint32_t frames : {128U, 512U}) {
    for (const uint32_t mode : {DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP, DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP}) {
      for (const uint32_t interpolation : {DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL, DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD, DAW_AUDIO_SAMPLE_INTERPOLATION_BEST}) {
        const Metrics m = measure(frames, mode, interpolation, all_up_two_octaves);
        std::cout << (first ? "" : ",\n") << "    {\"frames\":" << frames << ",\"mode\":\"" << (mode == DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP ? "loop" : "crossfade-loop")
                  << "\",\"interpolation\":\"" << (interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL ? "normal" : interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD ? "good" : "best")
                  << "\",\"medianUs\":" << m.median_us << ",\"p95Us\":" << m.p95_us << ",\"p99Us\":" << m.p99_us << ",\"medianBudgetPercent\":" << m.budget_percent << "}";
        first = false;
      }
    }
  }
  std::cout << "\n  ]\n}\n";
}
