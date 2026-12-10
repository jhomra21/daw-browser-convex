// The output meter block: post-fader level and peak of every live node of the published graph, through the public C API.
// One ctest per group (argv[1]).
#include "daw/audio_core.h"

#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string_view>
#include <vector>

namespace {

constexpr uint32_t kBlock = 256;
constexpr uint32_t kRate = 48000;
int failures = 0;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) {
  check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK);
}

struct Track {
  uint64_t id;
  uint32_t bus;
  float gain = 1.0F;
  uint32_t muted = 0;
  uint32_t soloed = 0;
};

// Tracks fed from input buses (one constant level each) into a master, plus an optional group node the first track routes through.
struct Rig {
  daw_audio_core_handle core = 0;
  uint32_t revision = 0;
  std::vector<float> levels;

  Rig() {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = kBlock, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  void publish(const std::vector<Track> &tracks, uint64_t group = 0) {
    std::vector<daw_audio_graph_node_descriptor> nodes;
    std::vector<daw_audio_graph_edge_descriptor> edges;
    const uint64_t master = 100;
    uint64_t edge_id = 1;
    for (const Track &track : tracks) {
      nodes.push_back({.id = track.id, .kind = DAW_AUDIO_GRAPH_NODE_SOURCE, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = track.bus,
        .mixer = {.instance_id = 1000 + track.id, .gain = track.gain, .muted = track.muted, .soloed = track.soloed}});
      const bool grouped = group != 0 && track.id == tracks.front().id;
      edges.push_back({.id = edge_id++, .from_node_id = track.id, .to_node_id = grouped ? group : master, .gain = 1.0F,
        .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER});
    }
    if (group != 0) {
      nodes.push_back({.id = group, .kind = DAW_AUDIO_GRAPH_NODE_MIXER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = DAW_AUDIO_GRAPH_INPUT_BUS_DISCONNECTED,
        .mixer = {.instance_id = 2000 + group, .gain = 1.0F}});
      edges.push_back({.id = edge_id++, .from_node_id = group, .to_node_id = master, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER});
    }
    nodes.push_back({.id = master, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = DAW_AUDIO_GRAPH_INPUT_BUS_DISCONNECTED});
    ++revision;
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = revision,
      .node_count = static_cast<uint32_t>(nodes.size()), .edge_count = static_cast<uint32_t>(edges.size()),
      .nodes = nodes.data(), .edges = edges.data()};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
    expect_ok(daw_audio_core_publish(core, revision), "publish");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  }

  // Processes `blocks` blocks with bus n holding levels[n]; returns the mean square of the last block's master output.
  std::array<double, 2> run(const std::vector<float> &bus_levels, uint32_t blocks) {
    std::vector<std::vector<float>> buses;
    std::vector<const float *> inputs;
    for (float level : bus_levels) buses.emplace_back(kBlock, level);
    for (const auto &bus : buses) { inputs.push_back(bus.data()); inputs.push_back(bus.data()); }
    std::vector<float> left(kBlock), right(kBlock);
    float *outputs[]{left.data(), right.data()};
    const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2,
      .input_bus_count = static_cast<uint32_t>(bus_levels.size()), .inputs = inputs.data(), .outputs = outputs,
      .graph_revision = revision};
    for (uint32_t index = 0; index < blocks; ++index) expect_ok(daw_audio_core_process(core, &block), "process");
    std::array<double, 2> square{};
    for (uint32_t frame = 0; frame < kBlock; ++frame) {
      square[0] += static_cast<double>(left[frame]) * left[frame] / kBlock;
      square[1] += static_cast<double>(right[frame]) * right[frame] / kBlock;
    }
    return square;
  }

  const daw_audio_meter_entry *entry(uint64_t id) const {
    const daw_audio_meter_block *meters = daw_audio_core_meters(core);
    for (uint32_t index = 0; meters != nullptr && index < meters->entry_count; ++index) {
      if (meters->entries[index].node_id == id) return &meters->entries[index];
    }
    return nullptr;
  }
};

void near(double actual, double expected, double tolerance, const char *what) {
  check(std::fabs(actual - expected) <= tolerance, what, actual, expected);
}

// Nothing is measured until a host asks: the block stays empty.
void off_by_default() {
  Rig rig;
  rig.publish({{1, 0}});
  rig.run({0.5F}, 4);
  check(daw_audio_core_meters(rig.core) != nullptr, "the block exists");
  check(daw_audio_core_meters(rig.core)->entry_count == 0, "no entries while disabled", daw_audio_core_meters(rig.core)->entry_count, 0);
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.run({0.5F}, 1);
  check(rig.entry(1) != nullptr, "an entry once enabled");
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 0), "disable");
  rig.run({0.5F}, 1);
  check(daw_audio_core_meters(rig.core)->entry_count == 0, "the next block after disabling clears it");
}

// Each track reports its own mean square and peak, keyed by node id, and the master reports what the host receives.
void levels() {
  Rig rig;
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.publish({{1, 0}, {2, 1}});
  const auto output = rig.run({0.5F, 0.25F}, 6);
  const daw_audio_meter_block *meters = daw_audio_core_meters(rig.core);
  check(meters->frame_count == kBlock, "frame count", meters->frame_count, kBlock);
  check(meters->entry_count == 3, "two tracks and the master", meters->entry_count, 3);
  const auto *a = rig.entry(1);
  const auto *b = rig.entry(2);
  const auto *master = rig.entry(100);
  check(a && b && master, "every live node has an entry");
  if (!a || !b || !master) return;
  near(a->mean_square[0], 0.25, 1e-4, "track 1 left mean square");
  near(a->mean_square[1], 0.25, 1e-4, "track 1 right mean square");
  near(a->peak[0], 0.5, 1e-4, "track 1 peak");
  near(b->peak[1], 0.25, 1e-4, "track 2 peak");
  near(master->mean_square[0], output[0], 1e-5, "master left matches the output block");
  near(master->mean_square[1], output[1], 1e-5, "master right matches the output block");
  near(master->peak[0], 0.75, 1e-4, "master peak is the sum of the tracks");
}

// The level is taken after the fader, mute and solo, not before.
void post_fader() {
  Rig rig;
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.publish({{1, 0, 0.5F}, {2, 1, 1.0F, 1}, {3, 2, 1.0F, 0, 0}});
  rig.run({0.8F, 0.8F, 0.8F}, 16);
  near(rig.entry(1)->peak[0], 0.4, 1e-3, "a half-gain fader halves the peak");
  near(rig.entry(2)->peak[0], 0.0, 1e-6, "a muted track reads zero");
  near(rig.entry(3)->peak[0], 0.8, 1e-3, "an unmuted track reads full");
  rig.publish({{1, 0, 1.0F, 0, 1}, {2, 1}, {3, 2}});
  rig.run({0.8F, 0.8F, 0.8F}, 16);
  near(rig.entry(1)->peak[0], 0.8, 1e-3, "the soloed track reads");
  near(rig.entry(2)->peak[0], 0.0, 1e-6, "an unsoloed track reads zero while another solos");
  near(rig.entry(100)->peak[0], 0.8, 1e-3, "the master hears only the soloed track");
}

// A group reports its own level and the master counts the group once; a peak above full scale is reported as it is, for the clip flag.
void group_and_clip() {
  Rig rig;
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.publish({{1, 0}, {2, 1}}, 50);
  rig.run({1.5F, 0.25F}, 16);
  near(rig.entry(1)->peak[0], 1.5, 1e-4, "a track over full scale reports its true peak");
  near(rig.entry(50)->peak[0], 1.5, 1e-4, "the group carries its member");
  near(rig.entry(100)->peak[0], 1.75, 1e-4, "the master counts the group once");
}

// Adding and removing a track while rendering changes the entries with the published graph.
void topology() {
  Rig rig;
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.publish({{1, 0}});
  rig.run({0.5F, 0.5F}, 8);
  check(rig.entry(2) == nullptr, "a track not yet added has no entry");
  rig.publish({{1, 0}, {2, 1}});
  rig.run({0.5F, 0.5F}, 16);
  check(rig.entry(2) != nullptr, "an added track gets an entry");
  rig.publish({{2, 1}});
  rig.run({0.5F, 0.5F}, 16);
  check(daw_audio_core_meters(rig.core)->entry_count == 2, "only live nodes are listed", daw_audio_core_meters(rig.core)->entry_count, 2);
  check(rig.entry(1) == nullptr, "a removed track leaves the block");
}

// Silence reads zero, and an unpublished graph leaves no stale levels.
void silence() {
  Rig rig;
  expect_ok(daw_audio_core_set_meters_enabled(rig.core, 1), "enable");
  rig.publish({{1, 0}});
  rig.run({0.5F}, 4);
  rig.run({0.0F}, 2);
  near(rig.entry(1)->mean_square[0], 0.0, 1e-9, "silence has no energy");
  near(rig.entry(100)->peak[1], 0.0, 1e-9, "silence has no peak");
}

}  // namespace

int main(int argc, char **argv) {
  const std::string_view group = argc > 1 ? argv[1] : "";
  if (group == "off-by-default") off_by_default();
  else if (group == "levels") levels();
  else if (group == "post-fader") post_fader();
  else if (group == "group-and-clip") group_and_clip();
  else if (group == "topology") topology();
  else if (group == "silence") silence();
  else {
    std::fprintf(stderr, "unknown group\n");
    return 2;
  }
  return failures == 0 ? 0 : 1;
}
