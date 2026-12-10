// DSP harness (docs: the DSP audit's test plan, dsp-for-vibecoders appendix A.2). One executable, one ctest per group: each
// group prints every measurement it gates on, and the process exits non-zero when a gate fails.
#include "dsp_harness.h"

#include <cstdio>

int main(int argc, char **argv) {
  if (argc != 2) {
    std::fprintf(stderr, "usage: daw-dsp-harness-test <group>\n");
    return 2;
  }
  for (const auto run : {harness::run_kernel_group, harness::run_graph_group, harness::run_synth_group}) {
    const int result = run(argv[1]);
    if (result >= 0) {
      std::printf("%s: %d failure(s)\n", argv[1], result);
      return result == 0 ? 0 : 1;
    }
  }
  std::fprintf(stderr, "unknown group %s\n", argv[1]);
  return 2;
}
