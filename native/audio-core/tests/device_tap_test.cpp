// The device tap: per-stage levels, gain reduction and instrument activity of the one node the host selects, through the
// public C API. One ctest per group (argv[1]).
#include "daw/audio_core.h"
#include "processor_contract_generated.h"
#include "synth_test_rig.h"

#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <string_view>
#include <vector>

namespace {

constexpr uint32_t kBlock = 512;

float db(double mean_square_ratio) { return static_cast<float>(10.0 * std::log10(mean_square_ratio)); }

daw_audio_utility_state utility_state(float gain_db) {
  return {.enabled = 1, .gain_db = gain_db, .input_mode = DAW_AUDIO_UTILITY_INPUT_MODE_STEREO, .width = 1.0F,
    .matrix = DAW_AUDIO_UTILITY_MATRIX_STEREO, .channel_mode = DAW_AUDIO_UTILITY_CHANNEL_MODE_BOTH, .dc_block = 0, .bass_mono_hz = 120.0F};
}

daw_audio_compressor_state compressor_state(float threshold_db) {
  return {.enabled = 1, .threshold_db = threshold_db, .ratio = 4.0F, .attack_ms = 0.1F, .release_ms = 5.0F, .dry_wet = 1.0F,
    .sidechain_frequency_hz = 120.0F, .sidechain_q = 0.707F};
}

// A source on bus 0 into a master, with a utility then a compressor on the source node, fed a constant `level`.
struct Chain {
  daw_audio_core_handle core = 0;
  daw_audio_utility_state utility;
  daw_audio_compressor_state compressor;

  Chain(float gain_db, float threshold_db) : utility(utility_state(gain_db)), compressor(compressor_state(threshold_db)) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = kBlock, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_SOURCE, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = 0},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
    const std::array<daw_audio_processor_descriptor, 2> processors{{
      {.node_id = 1, .instance_id = 101, .kind = DAW_AUDIO_PROCESSOR_KIND_UTILITY, .state_version = DAW_AUDIO_CORE_PROCESSOR_UTILITY_SCHEMA_VERSION,
        .state_size = sizeof(utility), .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .state = reinterpret_cast<const uint8_t *>(&utility)},
      {.node_id = 1, .instance_id = 102, .kind = DAW_AUDIO_PROCESSOR_KIND_COMPRESSOR, .state_version = DAW_AUDIO_CORE_PROCESSOR_COMPRESSOR_SCHEMA_VERSION,
        .state_size = sizeof(compressor), .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .state = reinterpret_cast<const uint8_t *>(&compressor)},
    }};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1,
      .processor_count = 2, .nodes = nodes.data(), .edges = &edge, .processors = processors.data()};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
    expect_ok(daw_audio_core_publish(core, 1), "publish");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  }
  ~Chain() { daw_audio_core_destroy(core); }
  Chain(const Chain &) = delete;
  Chain &operator=(const Chain &) = delete;

  void run(float level, uint32_t blocks) {
    std::vector<float> in(kBlock, level), out_left(kBlock), out_right(kBlock);
    const float *inputs[]{in.data(), in.data()};
    float *outputs[]{out_left.data(), out_right.data()};
    const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2,
      .input_bus_count = 1, .inputs = inputs, .outputs = outputs};
    for (uint32_t index = 0; index < blocks; ++index) expect_ok(daw_audio_core_process(core, &block), "process");
  }
};

// The stages come in chain order, keyed by instance id, and a +12 dB utility reads 12 dB between its input and output.
void stage_levels() {
  Chain chain(12.0F, 0.0F);
  expect_ok(daw_audio_core_set_device_tap_node(chain.core, 1), "select");
  chain.run(0.05F, 8);
  const daw_audio_device_tap_block &tap = *daw_audio_core_device_tap(chain.core);
  check(tap.node_id == 1 && tap.frame_count == kBlock, "the block names the selected node", static_cast<double>(tap.node_id), 1.0);
  check(tap.stage_count == 2, "one entry per chain stage", tap.stage_count, 2.0);
  if (tap.stage_count != 2) return;
  check(tap.stages[0].instance_id == 101 && tap.stages[0].stage_index == 0 && tap.stages[0].kind == DAW_AUDIO_PROCESSOR_KIND_UTILITY, "stage 0 is the utility");
  check(tap.stages[1].instance_id == 102 && tap.stages[1].stage_index == 1 && tap.stages[1].kind == DAW_AUDIO_PROCESSOR_KIND_COMPRESSOR, "stage 1 is the compressor");
  const auto &utility = tap.stages[0];
  check(std::fabs(utility.input_mean_square[0] - 0.0025F) < 1e-5F, "the utility's input is the source level", utility.input_mean_square[0], 0.0025);
  check(std::fabs(db(utility.output_mean_square[0] / utility.input_mean_square[0]) - 12.0F) < 0.2F, "+12 dB across the utility",
    db(utility.output_mean_square[0] / utility.input_mean_square[0]), 12.0);
  check(std::fabs(utility.input_peak[0] - 0.05F) < 1e-4F && utility.output_peak[0] > 0.19F, "peaks follow the levels", utility.output_peak[0], 0.2);
  check(std::fabs(tap.stages[1].input_mean_square[0] - utility.output_mean_square[0]) < 1e-6F, "a stage's input is the previous stage's output",
    tap.stages[1].input_mean_square[0], utility.output_mean_square[0]);
}

// A compressor over its threshold reports reduction in dB (positive), one under it reports 0, and a utility never does.
void gain_reduction() {
  {
    Chain over(0.0F, -24.0F);
    expect_ok(daw_audio_core_set_device_tap_node(over.core, 1), "select");
    over.run(0.5F, 8);
    const daw_audio_device_tap_block &tap = *daw_audio_core_device_tap(over.core);
    check(tap.stages[1].gain_reduction_db > 3.0F, "a compressor over threshold reduces gain", tap.stages[1].gain_reduction_db, 3.0);
    check(tap.stages[0].gain_reduction_db == 0.0F, "a utility reports no reduction", tap.stages[0].gain_reduction_db, 0.0);
  }
  Chain under(0.0F, 0.0F);
  expect_ok(daw_audio_core_set_device_tap_node(under.core, 1), "select");
  under.run(0.1F, 8);
  check(daw_audio_core_device_tap(under.core)->stages[1].gain_reduction_db == 0.0F, "a compressor under threshold reports 0",
    daw_audio_core_device_tap(under.core)->stages[1].gain_reduction_db, 0.0);
}

// Nothing is measured until a node is selected, and another node's selection leaves this one's block empty.
void selection() {
  Chain chain(0.0F, 0.0F);
  chain.run(0.1F, 2);
  check(daw_audio_core_device_tap(chain.core)->node_id == 0 && daw_audio_core_device_tap(chain.core)->stage_count == 0, "no selection, no block");
  expect_ok(daw_audio_core_set_device_tap_node(chain.core, 2), "select the master");
  chain.run(0.1F, 2);
  check(daw_audio_core_device_tap(chain.core)->node_id == 2 && daw_audio_core_device_tap(chain.core)->stage_count == 0, "a node with no chain reports no stages");
  expect_ok(daw_audio_core_set_device_tap_node(chain.core, 99), "select a node the graph does not hold");
  chain.run(0.1F, 2);
  check(daw_audio_core_device_tap(chain.core)->node_id == 0, "an unknown node leaves the block empty");
  expect_ok(daw_audio_core_set_device_tap_node(chain.core, 1), "select");
  chain.run(0.1F, 2);
  check(daw_audio_core_device_tap(chain.core)->stage_count == 2, "selecting again measures again");
  expect_ok(daw_audio_core_set_device_tap_node(chain.core, 0), "clear");
  chain.run(0.1F, 2);
  check(daw_audio_core_device_tap(chain.core)->node_id == 0 && daw_audio_core_device_tap(chain.core)->stage_count == 0, "clearing empties the block");
}

// One pad on note 36 (a 480-frame one-shot): the block of its note-on carries the note bit, one voice and its playhead.
void sampler_activity() {
  const std::vector<float> sample(480, 0.5F);
  const std::array<const float *, 1> planes{sample.data()};
  const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2,
    .max_assets = 4, .sample_rate_hz = kRate};
  daw_audio_core_handle core = 0;
  expect_ok(daw_audio_core_create(&config, &core), "create");
  const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
    {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK, .version = 1, .voice_capacity = 8}},
    {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
  }};
  const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
  const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1,
    .nodes = nodes.data(), .edges = &edge};
  expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
  const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = sample.size() * sizeof(float),
    .frame_count = static_cast<uint32_t>(sample.size()), .sample_rate_hz = kRate, .channel_count = 1, .planes = planes.data()};
  daw_audio_asset_handle asset = 0;
  expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
  const daw_audio_sample_zone zone{.asset = asset, .key_low = 36, .key_high = 36, .velocity_low = 1, .velocity_high = 127, .root_note = 36, .gain = 1.0F,
    .playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT, .start_frame = 0, .end_frame = 480, .envelope_mode = DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER};
  const daw_audio_sampler_state sampler{.version = 1, .zone_count = 1, .amp_sustain = 1.0F, .amp_release_ms = 6.0F, .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS,
    .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F, .retrigger = 1, .interpolation = DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD};
  expect_ok(daw_audio_core_configure_sampler(core, 1, &sampler, &zone), "configure");
  expect_ok(daw_audio_core_publish(core, 1), "publish");
  const daw_audio_transport_state transport{.epoch = 1, .running = 1};
  expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  expect_ok(daw_audio_core_set_device_tap_node(core, 1), "select");
  uint64_t sequence = 0;
  const auto render = [&](bool note_on) {
    std::array<float, 128> left{}, right{};
    float *outputs[]{left.data(), right.data()};
    const daw_audio_instrument_event event{.node_id = 1, .note_id = 1, .sequence = ++sequence, .epoch = 1, .frame_offset = 0,
      .type = DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, .note = 36, .value = 1.0F};
    const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = 128, .channel_count = 2, .outputs = outputs,
      .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = note_on ? 1u : 0u, .instrument_events = note_on ? &event : nullptr};
    expect_ok(daw_audio_core_process(core, &block), "process");
  };
  render(true);
  const daw_audio_device_tap_block &tap = *daw_audio_core_device_tap(core);
  check((tap.note_on_bits[36 / 32] >> (36 % 32) & 1u) == 1u, "the note-on block carries the note bit");
  check(tap.active_voices == 1, "one voice is sounding", tap.active_voices, 1.0);
  check(tap.playhead_count == 1 && tap.playheads[0] > 0.2F && tap.playheads[0] < 0.35F, "the playhead is a fraction of the sample", tap.playheads[0], 128.0 / 480.0);
  render(false);
  check(tap.note_on_bits[1] == 0 && tap.note_on_bits[0] == 0, "the bit is only in the block of the note-on");
  check(tap.playhead_count == 1 && tap.playheads[0] > 0.5F && tap.playheads[0] < 0.6F, "the playhead moves on", tap.playheads[0], 256.0 / 480.0);
  for (uint32_t index = 0; index < 4; ++index) render(false);
  check(tap.active_voices == 0 && tap.playhead_count == 0, "the voice is gone once the sample ends", tap.active_voices, 0.0);
  daw_audio_core_destroy(core);
}

// A held synth note counts as a voice; once released and the envelope ends the count returns to 0.
void synth_activity() {
  Rig rig(base_synth(), 8);
  expect_ok(daw_audio_core_set_device_tap_node(rig.core, 1), "select");
  rig.note_on(1, 60, 0);
  rig.note_off(1, 60, 128);
  rig.run(128);
  const daw_audio_device_tap_block &tap = *daw_audio_core_device_tap(rig.core);
  check(tap.active_voices == 1, "the held note is a voice", tap.active_voices, 1.0);
  check((tap.note_on_bits[60 / 32] >> (60 % 32) & 1u) == 1u, "the note-on block carries the note bit");
  rig.run(8192);
  check(tap.active_voices == 0, "no voice after the release", tap.active_voices, 0.0);
  check(tap.playhead_count == 0, "a synth has no playhead", tap.playhead_count, 0.0);
}

}  // namespace

int main(int argc, char **argv) {
  const std::string_view group = argc > 1 ? argv[1] : "";
  if (group == "stage-levels") stage_levels();
  else if (group == "gain-reduction") gain_reduction();
  else if (group == "selection") selection();
  else if (group == "sampler-activity") sampler_activity();
  else if (group == "synth-activity") synth_activity();
  else {
    std::fprintf(stderr, "unknown group\n");
    return 2;
  }
  return failures == 0 ? 0 : 1;
}
