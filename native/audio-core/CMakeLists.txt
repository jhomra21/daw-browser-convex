cmake_minimum_required(VERSION 3.20)
project(daw_audio_core LANGUAGES C CXX)
include(CTest)

# Keep this recursive directory/extension scan aligned with portable-wasm-source-hash.ts.
file(GLOB_RECURSE DAW_AUDIO_CORE_SOURCE_HASH_INPUTS CONFIGURE_DEPENDS
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.h"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.hpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.c"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/*.inc"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.h"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.hpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.c"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/include/*.inc"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.h"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.hpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.c"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/*.inc"
)
list(APPEND DAW_AUDIO_CORE_SOURCE_HASH_INPUTS
  "${CMAKE_SOURCE_DIR}/CMakeLists.txt"
  "${CMAKE_CURRENT_SOURCE_DIR}/CMakeLists.txt"
)

# Writes <runner>.source-hash.txt only after the runner links, naming the sources and the binary it was built from.
# Inputs that are not compiled into the runner (CMake files, the hash script) still relink it, so the stamp follows them.
function(add_fixture_runner_source_hash_stamp target runner)
  set_property(TARGET ${target} APPEND PROPERTY LINK_DEPENDS
    ${DAW_AUDIO_CORE_SOURCE_HASH_INPUTS}
    "${CMAKE_CURRENT_SOURCE_DIR}/scripts/portable-wasm-source-hash.ts"
  )
  add_custom_command(TARGET ${target} POST_BUILD
    COMMAND bun "${CMAKE_CURRENT_SOURCE_DIR}/scripts/portable-wasm-source-hash.ts"
      --runner ${runner} --binary "$<TARGET_FILE:${target}>" "$<TARGET_FILE:${target}>.source-hash.txt"
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}/.."
    VERBATIM
  )
endfunction()

option(DAW_AUDIO_CORE_BUILD_WASM "Build the optimized production Emscripten audio core." OFF)
option(DAW_AUDIO_CORE_BUILD_WASM_HARNESS "Build the Emscripten-compatible audio-core fixture harness." OFF)

set(DAW_AUDIO_CORE_SOURCES
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_assets.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_graph_prepare.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_graph_render.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_instruments.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_sampled_instruments.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_mixer.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_native_hooks.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_parameters.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_prepare.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_process.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_publication.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_recording.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_slots.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_sources.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_validation.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/audio_core_wasm.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_autofilter.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_compressor.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_delay.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_eq.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_gate.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_limiter.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_lofi.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_modulation.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_registry.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_reverb.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_saturator.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_spectral.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/src/processor_utility.cpp
)
# The host test compiles the core with its own fault-injection definition instead of linking the library.
set(DAW_AUDIO_CORE_SOURCES ${DAW_AUDIO_CORE_SOURCES} PARENT_SCOPE)
add_library(daw-audio-core STATIC ${DAW_AUDIO_CORE_SOURCES})
target_compile_features(daw-audio-core PUBLIC cxx_std_20)
target_include_directories(daw-audio-core PUBLIC include generated)
if(NOT CMAKE_SYSTEM_NAME STREQUAL "Emscripten")
  target_compile_definitions(
    daw-audio-core
    PUBLIC
      DAW_AUDIO_CORE_ENABLE_NATIVE_GRAPH_HOOKS=1
      DAW_AUDIO_CORE_USE_PERSISTENT_VALIDATION_SCRATCH=1
  )
endif()

if(MSVC)
  target_compile_options(daw-audio-core PRIVATE /W4 /WX /EHs-c- /GR-)
else()
  target_compile_options(daw-audio-core PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
endif()
# Without WebAssembly SIMD the resampler's 4-lane vectors are scalarised in the browser (Chrome 91, Firefox 89, Safari 16.4).
if(CMAKE_SYSTEM_NAME STREQUAL "Emscripten")
  target_compile_options(daw-audio-core PRIVATE -msimd128)
endif()

if(BUILD_TESTING)
  add_executable(daw-audio-core-test tests/audio_core_test.cpp tests/utility_fixture.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-audio-core-test PRIVATE cxx_std_20)
  target_link_libraries(daw-audio-core-test PRIVATE daw-audio-core)
  add_test(NAME daw-audio-core-test COMMAND daw-audio-core-test)
  add_test(NAME daw-spectral-spectral-transfer-late COMMAND daw-audio-core-test --phase-4-contract spectral-transfer-late)
  foreach(contract IN ITEMS spectral-snapshot-mode spectral-frozen-tone spectral-transfer-flat
      spectral-transfer-pink spectral-transfer-narrow spectral-transfer-endpoints
      spectral-transfer-relearn spectral-recapture-bound
      spectral-freeze-gesture-0 spectral-freeze-gesture-1
      spectral-freeze-gesture-2 spectral-freeze-gesture-3
      spectral-freeze-toggle-0 spectral-freeze-toggle-1)
    add_test(NAME daw-spectral-${contract}
      COMMAND daw-audio-core-test --phase-4-contract ${contract})
  endforeach()
  add_test(NAME daw-phase6i-replacement-silences-the-voices-of-a-missing-zone
    COMMAND daw-audio-core-test --phase-6i-contract zones-gone-heard)
  # A voice that names a zone the instrument no longer has is cleared by the next render block, so no audio or public
  # status shows it. Only this variant, which includes the core sources, can read the carried voices.
  add_executable(daw-audio-core-voice-state-test tests/audio_core_test.cpp tests/utility_fixture.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-audio-core-voice-state-test PRIVATE cxx_std_20)
  target_include_directories(daw-audio-core-voice-state-test PRIVATE include generated)
  target_compile_definitions(daw-audio-core-voice-state-test PRIVATE
    DAW_AUDIO_CORE_ENABLE_NATIVE_GRAPH_HOOKS=1 DAW_AUDIO_CORE_USE_PERSISTENT_VALIDATION_SCRATCH=1
    DAW_AUDIO_CORE_TEST_SPECTRAL_INTERNALS=1)
  add_test(NAME daw-phase6i-replacement-leaves-no-voice-on-a-missing-zone
    COMMAND daw-audio-core-voice-state-test --phase-6i-contract zones-gone)
  # Synth voice modes (S6): one ctest per group, through the public C API.
  add_executable(daw-synth-voice-modes-test tests/synth_voice_modes_test.cpp)
  target_compile_features(daw-synth-voice-modes-test PRIVATE cxx_std_20)
  target_link_libraries(daw-synth-voice-modes-test PRIVATE daw-audio-core)
  foreach(group steal mono glide unison drift retrigger publication wire)
    add_test(NAME daw-synth-voice-modes-${group} COMMAND daw-synth-voice-modes-test ${group})
  endforeach()
  # Sampler and Drum Rack playback (SMP-1, SMP-4, DRM-2): one ctest per group, through the public C API.
  add_executable(daw-sampler-playback-test tests/sampler_playback_test.cpp)
  target_compile_features(daw-sampler-playback-test PRIVATE cxx_std_20)
  target_link_libraries(daw-sampler-playback-test PRIVATE daw-audio-core)
  foreach(group loop-end loop-interpolation crossfade velocity round-robin pad trigger-gate choke validation
    interpolation-sweep interpolation-alias interpolation-level interpolation-onset interpolation-loop interpolation-region
    interpolation-channels interpolation-realtime interpolation-validation
    smp4-end-fade smp6-flat smp6-resonant smp6-response smp6-moving smp6-switch drm1-attack drm1-hold-decay drm1-reverse drm1-velocity drm1-validation)
    # (the harness runs the "energy" group itself and reads its output)
    add_test(NAME daw-sampler-playback-${group} COMMAND daw-sampler-playback-test ${group})
  endforeach()
  # Re-Pitch playback of a sample source (playback_rate): one ctest per group, through the public C API.
  add_executable(daw-repitch-source-test tests/repitch_source_test.cpp)
  target_compile_features(daw-repitch-source-test PRIVATE cxx_std_20)
  target_link_libraries(daw-repitch-source-test PRIVATE daw-audio-core)
  foreach(group click end mixed-rate seam validation quality)
    add_test(NAME daw-repitch-source-${group} COMMAND daw-repitch-source-test ${group})
  endforeach()
  # Band-limited resampling of a sample source (SNR, aliasing, bypass, seam, paged margin, CPU): one ctest per group.
  add_executable(daw-resampler-test tests/resampler_test.cpp)
  target_compile_features(daw-resampler-test PRIVATE cxx_std_20)
  target_link_libraries(daw-resampler-test PRIVATE daw-audio-core)
  foreach(group snr alias bypass seam paged)
    add_test(NAME daw-resampler-${group} COMMAND daw-resampler-test ${group})
  endforeach()
  # The CPU gate only means something optimised.
  add_test(NAME daw-resampler-bench COMMAND daw-resampler-test bench CONFIGURATIONS Release RelWithDebInfo)
  # Drum Rack with 128 pads (zone and asset limits, every note, empty pads): one ctest per group, through the public C API.
  add_executable(daw-drum-rack-pads-test tests/drum_rack_pads_test.cpp)
  target_compile_features(daw-drum-rack-pads-test PRIVATE cxx_std_20)
  target_link_libraries(daw-drum-rack-pads-test PRIVATE daw-audio-core)
  foreach(group every-note empty-pads limits realtime pad-fields-republish)
    # (the harness runs the "levels" group itself and reads its output)
    add_test(NAME daw-drum-rack-pads-${group} COMMAND daw-drum-rack-pads-test ${group})
  endforeach()
  # The device tap (per-stage levels, gain reduction and instrument activity of one selected node): one ctest per group.
  add_executable(daw-device-tap-test tests/device_tap_test.cpp)
  target_compile_features(daw-device-tap-test PRIVATE cxx_std_20)
  target_link_libraries(daw-device-tap-test PRIVATE daw-audio-core)
  foreach(group stage-levels gain-reduction selection sampler-activity synth-activity velocity-zero)
    add_test(NAME daw-device-tap-${group} COMMAND daw-device-tap-test ${group})
  endforeach()
  # The cost of the tap only means something optimised.
  add_test(NAME daw-device-tap-bench COMMAND daw-device-tap-test bench CONFIGURATIONS Release RelWithDebInfo)
  # The output meter block (post-fader level and peak of every live node): one ctest per group.
  add_executable(daw-meter-test tests/meter_test.cpp)
  target_compile_features(daw-meter-test PRIVATE cxx_std_20)
  target_link_libraries(daw-meter-test PRIVATE daw-audio-core)
  foreach(group off-by-default levels post-fader group-and-clip topology silence)
    add_test(NAME daw-meter-${group} COMMAND daw-meter-test ${group})
  endforeach()
  # Synth modulation and velocity (S7, S9): one ctest per group, through the public C API.
  add_executable(daw-synth-modulation-test tests/synth_modulation_test.cpp)
  target_compile_features(daw-synth-modulation-test PRIVATE cxx_std_20)
  target_link_libraries(daw-synth-modulation-test PRIVATE daw-audio-core)
  foreach(group amp-lfo rate sync random matrix velocity lfo-phase wire)
    add_test(NAME daw-synth-modulation-${group} COMMAND daw-synth-modulation-test ${group})
  endforeach()
  # Instrument automation lanes (Synth, Sampler, Granular): one ctest per group, through the public C API.
  add_executable(daw-instrument-parameter-test tests/instrument_parameter_test.cpp)
  target_compile_features(daw-instrument-parameter-test PRIVATE cxx_std_20)
  target_link_libraries(daw-instrument-parameter-test PRIVATE daw-audio-core)
  foreach(group synth sampler granular instances validation restart-synth restart-sampler restart-granular release-synth release-sampler release-granular)
    add_test(NAME daw-instrument-parameter-${group} COMMAND daw-instrument-parameter-test ${group})
  endforeach()
  # Synth expression (S8): one ctest per group, through the public C API.
  add_executable(daw-synth-expression-test tests/synth_expression_test.cpp)
  target_compile_features(daw-synth-expression-test PRIVATE cxx_std_20)
  target_link_libraries(daw-synth-expression-test PRIVATE daw-audio-core)
  foreach(group bend frame blocks global per-note note-pb transpose sources publication validation wire)
    add_test(NAME daw-synth-expression-${group} COMMAND daw-synth-expression-test ${group})
  endforeach()
  # Shared DSP blocks (src/dsp, header-only). One ctest per block group; the executable prints each measured value.
  add_executable(daw-dsp-blocks-test tests/dsp_blocks_test.cpp)
  target_compile_features(daw-dsp-blocks-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-dsp-blocks-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-dsp-blocks-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS smoother safety latency delay oversampler adaa filters lfo oscillator)
    add_test(NAME daw-dsp-blocks-${group} COMMAND daw-dsp-blocks-test ${group})
  endforeach()
  # DSP harness: the checks of the DSP audit's test plan (bypass toggles, lookahead automation, aliasing, block sizes, transfer curves,
  # modulated filters, chaos at every rate, synth envelopes), one ctest per group; the executable prints each measurement.
  add_executable(daw-dsp-harness-test tests/dsp_harness_test.cpp tests/dsp_harness_kernels.cpp tests/dsp_harness_graph.cpp tests/dsp_harness_synth.cpp)
  target_compile_features(daw-dsp-harness-test PRIVATE cxx_std_20)
  target_link_libraries(daw-dsp-harness-test PRIVATE daw-audio-core)
  foreach(group IN ITEMS bypass limiter-lookahead denormal alias blocks transfer delay-sweep eq-sweep chaos
      synth-velocity-zero synth-envelope-floor synth-all-sound-off synth-steal-saturation)
    add_test(NAME daw-dsp-harness-${group} COMMAND daw-dsp-harness-test ${group})
  endforeach()
  # Timings only mean something optimised.
  foreach(group IN ITEMS silence-bench spectral-burst)
    add_test(NAME daw-dsp-harness-${group} COMMAND daw-dsp-harness-test ${group} CONFIGURATIONS Release RelWithDebInfo)
  endforeach()
  # Synth filter extremes (src/dsp/synth_filter.h), measured on the filter class.
  add_executable(daw-synth-filter-test tests/synth_filter_test.cpp)
  target_compile_features(daw-synth-filter-test PRIVATE cxx_std_20)
  add_test(NAME daw-synth-filter-bandpass COMMAND daw-synth-filter-test bandpass)
  add_test(NAME daw-synth-filter-order COMMAND daw-synth-filter-test order)
  # Granular HQ reads at the folds of the source, through the public C API.
  add_executable(daw-granular-fold-test tests/granular_fold_test.cpp)
  target_compile_features(daw-granular-fold-test PRIVATE cxx_std_20)
  target_link_libraries(daw-granular-fold-test PRIVATE daw-audio-core)
  add_test(NAME daw-granular-fold-hq COMMAND daw-granular-fold-test hq-fold)
  # Auto Filter kernel (src/autofilter_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-autofilter-test tests/autofilter_test.cpp)
  target_compile_features(daw-autofilter-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-autofilter-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-autofilter-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS clean alias latency resonance slope switch modulation safety)
    add_test(NAME daw-autofilter-${group} COMMAND daw-autofilter-test ${group})
  endforeach()
  # Chorus/Flanger, Ensemble and Phaser kernels. One ctest per measurement group; the executable prints each value.
  add_executable(daw-modulation-test tests/modulation_test.cpp)
  target_compile_features(daw-modulation-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-modulation-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-modulation-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS loop level feedback latency safety stereo average pan sync click)
    add_test(NAME daw-modulation-${group} COMMAND daw-modulation-test ${group})
  endforeach()
  # Spectral kernel (src/spectral_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-spectral-test tests/spectral_test.cpp)
  target_compile_features(daw-spectral-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-spectral-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-spectral-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS gate threshold neutral hpss hpss-window freeze noise shift morph cost)
    add_test(NAME daw-spectral-kernel-${group} COMMAND daw-spectral-test ${group})
  endforeach()
  # Limiter kernel (src/limiter_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-limiter-test tests/limiter_test.cpp)
  target_compile_features(daw-limiter-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-limiter-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-limiter-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS attack ceiling lowrate gain auto latency clean safety cpu)
    add_test(NAME daw-limiter-${group} COMMAND daw-limiter-test ${group})
  endforeach()
  # Compressor kernel (src/compressor_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-compressor-test tests/compressor_test.cpp)
  target_compile_features(daw-compressor-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-compressor-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-compressor-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS detector safety smoothing sidechain latency release makeup expand cpu)
    add_test(NAME daw-compressor-${group} COMMAND daw-compressor-test ${group})
  endforeach()
  # Gate kernel (src/gate_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-gate-test tests/gate_test.cpp)
  target_compile_features(daw-gate-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-gate-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-gate-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS detector timing hold expander controls sidechain safety latency cpu)
    add_test(NAME daw-gate-${group} COMMAND daw-gate-test ${group})
  endforeach()
  # EQ band designs (src/dsp/eq_band.h) against the analog prototypes.
  add_executable(daw-eq-design-test tests/eq_design_test.cpp)
  target_compile_features(daw-eq-design-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-eq-design-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-eq-design-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group IN ITEMS accuracy nearNyquistPoles poleTable slopes stability)
    add_test(NAME daw-eq-design-${group} COMMAND daw-eq-design-test ${group})
  endforeach()
  # Not tests: the generator writes the EQ pole tables, the bench prints the cost of every EQ band design.
  add_executable(daw-eq-pole-table-generator tools/eq_pole_table_generator.cpp)
  target_compile_features(daw-eq-pole-table-generator PRIVATE cxx_std_20)
  add_executable(daw-eq-design-bench tools/eq_design_bench.cpp)
  target_compile_features(daw-eq-design-bench PRIVATE cxx_std_20)
  add_executable(daw-audio-core-graph-fixture tests/graph_fixture_cli.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-audio-core-graph-fixture PRIVATE cxx_std_20)
  target_link_libraries(daw-audio-core-graph-fixture PRIVATE daw-audio-core)
  add_fixture_runner_source_hash_stamp(daw-audio-core-graph-fixture native)
  # Reverb kernel (src/reverb_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-reverb-test tests/reverb_test.cpp)
  target_compile_features(daw-reverb-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-reverb-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-reverb-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group decay shelves freeze stereo guards rates)
    add_test(NAME daw-reverb-${group} COMMAND daw-reverb-test ${group})
  endforeach()

  # Delay kernel (src/delay_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-delay-test tests/delay_test.cpp)
  target_compile_features(daw-delay-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-delay-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-delay-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group position fractional click filter sync freeze safety)
    add_test(NAME daw-delay-${group} COMMAND daw-delay-test ${group})
  endforeach()

  # Saturator kernel (src/saturator_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-saturator-test tests/saturator_test.cpp)
  target_compile_features(daw-saturator-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-saturator-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-saturator-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group unity continuity alias color postclip step dry safety)
    add_test(NAME daw-saturator-${group} COMMAND daw-saturator-test ${group})
  endforeach()

  # Lo-Fi kernel (src/lofi_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-lofi-test tests/lofi_test.cpp)
  target_compile_features(daw-lofi-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-lofi-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-lofi-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group bits rate prefilter subsample clip floor safety)
    add_test(NAME daw-lofi-${group} COMMAND daw-lofi-test ${group})
  endforeach()

  # Utility kernel (src/utility_kernel.h). One ctest per measurement group; the executable prints each value.
  add_executable(daw-utility-test tests/utility_test.cpp)
  target_compile_features(daw-utility-test PRIVATE cxx_std_20)
  if(MSVC)
    target_compile_options(daw-utility-test PRIVATE /W4 /WX /EHs-c- /GR-)
  else()
    target_compile_options(daw-utility-test PRIVATE -Wall -Wextra -Werror -fno-exceptions -fno-rtti)
  endif()
  foreach(group step dc bassmono balance channel width safety)
    add_test(NAME daw-utility-${group} COMMAND daw-utility-test ${group})
  endforeach()

  # Not a test: prints the cost of one Reverb per frame from graph fixtures (tools/reverb-bench-fixtures.ts).
  add_executable(daw-reverb-bench tools/reverb_bench.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-reverb-bench PRIVATE cxx_std_20)
  target_link_libraries(daw-reverb-bench PRIVATE daw-audio-core)

  # Not a test: prints the cost of each modulation effect per frame from graph fixtures (tools/modulation-bench-fixtures.ts).
  add_executable(daw-modulation-bench tools/modulation_bench.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-modulation-bench PRIVATE cxx_std_20)
  target_link_libraries(daw-modulation-bench PRIVATE daw-audio-core)

  # Not a test: prints the cost per frame and the worst block of each Spectral setting from graph fixtures (tools/spectral-bench-fixtures.ts).
  add_executable(daw-spectral-bench tools/spectral_bench.cpp tests/graph_fixture.cpp)
  target_compile_features(daw-spectral-bench PRIVATE cxx_std_20)
  target_link_libraries(daw-spectral-bench PRIVATE daw-audio-core)
endif()

if(DAW_AUDIO_CORE_BUILD_WASM OR DAW_AUDIO_CORE_BUILD_WASM_HARNESS)
  if(NOT CMAKE_SYSTEM_NAME STREQUAL "Emscripten")
    message(FATAL_ERROR "Wasm audio-core targets require Emscripten. Configure with emcmake cmake.")
  endif()
  set(DAW_AUDIO_CORE_WASM_EXPORTS
    _malloc
    _free
    _daw_audio_core_get_abi_version
    _daw_audio_core_wasm_utility_initialize
    _daw_audio_core_wasm_utility_process
    _daw_audio_core_wasm_asset_initialize
    _daw_audio_core_wasm_register_pcm_asset
    _daw_audio_core_wasm_release_asset
    _daw_audio_core_wasm_graph_initialize
    _daw_audio_core_wasm_graph_initialize_planar
    _daw_audio_core_wasm_graph_prepare
    _daw_audio_core_wasm_graph_prepared_continuity
    _daw_audio_core_wasm_graph_publish
    _daw_audio_core_wasm_graph_cancel
    _daw_audio_core_wasm_graph_process
    _daw_audio_core_wasm_graph_process_planar
    _daw_audio_core_wasm_graph_set_transport
    _daw_audio_core_wasm_graph_set_device_tap_node
    _daw_audio_core_wasm_graph_device_tap
    _daw_audio_core_wasm_graph_set_meters_enabled
    _daw_audio_core_wasm_graph_meters
    _daw_audio_core_wasm_graph_schedule_sample_source
    _daw_audio_core_wasm_graph_replace_sample_sources
    _daw_audio_core_wasm_graph_reset_sample_sources
    _daw_audio_core_wasm_graph_register_pcm_asset
    _daw_audio_core_wasm_graph_release_asset
    _daw_audio_core_wasm_graph_configure_synth
    _daw_audio_core_wasm_graph_configure_sampler
    _daw_audio_core_wasm_graph_configure_granular
    _daw_audio_core_wasm_graph_create_paged_asset
    _daw_audio_core_wasm_graph_write_paged_asset_page
    _daw_audio_core_wasm_graph_prepare_paged_asset
    _daw_audio_core_wasm_graph_schedule_prepared_sample_source
    _daw_audio_core_wasm_graph_release_paged_preparation
    _daw_audio_core_wasm_graph_trim_paged_asset
    _daw_audio_core_wasm_graph_paged_sub_abi_version
    _daw_audio_core_wasm_graph_paged_page_frames
    _daw_audio_core_wasm_graph_paged_slot_count
    _daw_audio_core_wasm_recording_capture_initialize
    _daw_audio_core_wasm_recording_capture_process
    _daw_audio_core_wasm_recording_capture_process_monitor
    _daw_audio_core_wasm_recording_capture_dequeue
    _daw_audio_core_wasm_recording_capture_finalize
    _daw_audio_core_wasm_recording_capture_cancel
    _daw_audio_core_wasm_recording_capture_get_diagnostics
  )

  function(configure_audio_core_wasm_target target exports)
    list(JOIN exports "," exports_csv)
    target_compile_features(${target} PRIVATE cxx_std_20)
    target_compile_options(${target} PRIVATE -O3 -flto -msimd128 -fno-exceptions -fno-rtti)
    target_link_libraries(${target} PRIVATE daw-audio-core)
    target_link_options(${target} PRIVATE
      -O3
      -flto
      -msimd128
      -sSTANDALONE_WASM
      --no-entry
      -sINITIAL_MEMORY=268435456
      -sALLOW_MEMORY_GROWTH=0
      -sSTACK_SIZE=8388608
      "-sEXPORTED_FUNCTIONS=${exports_csv}"
      -sWASM_BIGINT
    )
    set_target_properties(${target} PROPERTIES SUFFIX ".wasm")
  endfunction()
endif()

if(DAW_AUDIO_CORE_BUILD_WASM)
  add_executable(daw-audio-core-wasm src/wasm_entry.cpp)
  configure_audio_core_wasm_target(daw-audio-core-wasm "${DAW_AUDIO_CORE_WASM_EXPORTS}")
  set_property(TARGET daw-audio-core daw-audio-core-wasm PROPERTY INTERPROCEDURAL_OPTIMIZATION TRUE)
endif()

if(DAW_AUDIO_CORE_BUILD_WASM_HARNESS)
  add_executable(daw-audio-core-wasm-harness tests/wasm_harness.cpp tests/utility_fixture.cpp tests/graph_fixture.cpp)
  set(DAW_AUDIO_CORE_WASM_HARNESS_EXPORTS
    ${DAW_AUDIO_CORE_WASM_EXPORTS}
    _daw_audio_core_wasm_harness_abi_version
    _daw_audio_core_wasm_harness_struct_layout
    _daw_audio_core_wasm_fixture_protocol_version
    _daw_audio_core_graph_fixture_protocol_version
    _daw_audio_core_run_utility_fixture
    _daw_audio_core_run_graph_fixture
  )
  configure_audio_core_wasm_target(daw-audio-core-wasm-harness "${DAW_AUDIO_CORE_WASM_HARNESS_EXPORTS}")
  add_fixture_runner_source_hash_stamp(daw-audio-core-wasm-harness wasm)
endif()
