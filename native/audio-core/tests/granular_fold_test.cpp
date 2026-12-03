// Granular HQ reads where a grain folds back from an end of the source, through the public C API. A constant source has the same level at
// every position, so a grain that plays through the fold must sound exactly like the same grain far from the ends.
#include "daw/audio_core.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr uint32_t kBlock = 128;
constexpr uint32_t kSourceFrames = 48000;
int failures = 0;

void expect_ok(daw_audio_core_result result, const char *what) {
  if (result == DAW_AUDIO_CORE_OK) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (result %d)\n", what, static_cast<int>(result));
}

// One granular node into a master, played with one note at C4 for `frames` frames; the left channel.
std::vector<float> render(float position, float pitch_semitones, uint32_t frames) {
  const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = kBlock, .max_channels = 2, .max_assets = 1,
    .sample_rate_hz = kRate};
  daw_audio_core_handle core = 0;
  expect_ok(daw_audio_core_create(&config, &core), "create");
  const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
    {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, .version = 1, .voice_capacity = 1}},
    {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
  }};
  const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
  const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1,
    .nodes = nodes.data(), .edges = &edge};
  expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
  const std::vector<float> pcm(kSourceFrames, 0.5F);
  const std::array<const float *, 2> planes{pcm.data(), nullptr};
  const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = pcm.size() * sizeof(float),
    .frame_count = kSourceFrames, .sample_rate_hz = kRate, .channel_count = 1, .planes = planes.data()};
  daw_audio_asset_handle asset = 0;
  expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
  const daw_audio_granular_state granular{.version = 1, .asset = asset, .seed = 77, .max_grains = 32, .shape = 0.5F, .grain_size_ms = 50.0F,
    .density_hz = 40.0F, .position = position, .pitch_semitones = pitch_semitones, .root_note = 60, .amp_sustain = 1.0F, .amp_release_ms = 5.0F,
    .key_follow = 1.0F, .hi_quality = 1};
  expect_ok(daw_audio_core_configure_granular(core, 1, &granular), "configure granular");
  expect_ok(daw_audio_core_publish(core, 1), "publish");
  const daw_audio_transport_state transport{.epoch = 1, .running = 1};
  expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  std::vector<float> left;
  for (uint32_t at = 0; at < frames; at += kBlock) {
    std::vector<daw_audio_instrument_event> events;
    if (at == 0) events.push_back({.node_id = 1, .note_id = 1, .sequence = 1, .epoch = 1, .frame_offset = 0, .type = DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, .note = 60, .value = 1.0F});
    std::array<float, kBlock> out_left{}, out_right{};
    float *outputs[]{out_left.data(), out_right.data()};
    const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2, .outputs = outputs,
      .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = static_cast<uint32_t>(events.size()),
      .instrument_events = events.empty() ? nullptr : events.data()};
    expect_ok(daw_audio_core_process(core, &block), "process");
    left.insert(left.end(), out_left.begin(), out_left.end());
  }
  daw_audio_core_destroy(core);
  return left;
}

// At +12 semitones a 50 ms grain reads 4800 source frames. Starting 2400 before the last frame, it folds back at the middle of its window,
// where the window is at its widest. Zero taps past the end made a notch there (about 2 dB).
void hq_read_through_the_fold_keeps_its_level() {
  const std::vector<float> clear = render(0.1F, 12.0F, 24000);
  const std::vector<float> folded = render(static_cast<float>(kSourceFrames - 1 - 2400) / static_cast<float>(kSourceFrames - 1), 12.0F, 24000);
  double largest = 0.0;
  double loudest = 0.0;
  for (size_t index = 4800; index < clear.size(); ++index) {
    largest = std::max(largest, static_cast<double>(std::fabs(folded[index] - clear[index])));
    loudest = std::max(loudest, static_cast<double>(std::fabs(clear[index])));
  }
  const double notch_db = 20.0 * std::log10(1.0 - largest / loudest);
  std::printf("  largest difference from the same read far from the ends: %.5f of %.5f (a %.2f dB notch)\n", largest, loudest, notch_db);
  if (largest > 1e-4 * loudest) {
    ++failures;
    std::fprintf(stderr, "FAIL: the folded read differs from the clear one by %.3g of the level\n", largest / loudest);
  }
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  if (std::strcmp(group, "hq-fold") == 0) {
    hq_read_through_the_fold_keeps_its_level();
  } else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
