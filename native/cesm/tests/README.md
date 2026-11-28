# CESM tests — evidence

Standalone harness that compiles the core + QuickJS adapter against the
real runtime (`libqjs.a` from the root `quickjs-ng` clone) and runs
on x86 without Android. The Hermes adapter is compile-checked against
the vendored JSI headers; its runtime is verified on device.

## How to run

```bash
cd framework/native/cesm/tests
cmake -B build -S . && cmake --build build && ./build/cesm_tests
```

`QJS_ROOT` (cache var) points to `../../../../quickjs-ng` by default.

## Result — 2026-10-02, x86_64, GCC 13.3.0, quickjs-ng v0.16.2

```
== 35 tests, 0 failures ==
```

| Test | What it proves |
| --- | --- |
| core_create_attach_release | create/attach/release, invalid handle after release, live projection stays valid |
| core_capability_gate | no gate → Denied; per-requester gate |
| core_duplicate_and_invalid | duplicate, byteLength 0, invalid mode, unknown handle |
| core_projection_outlives_release | projection shared_ptr retains the region after registry release |
| core_engine_registry | registerEngine + introspection |
| core_clear_session_boundary | clear() removes the registry; live projection keeps data; name reusable |
| slots_roundtrip | f64 write/read, seq version |
| slots_bounds_and_access | out of range, read-only region |
| slots_batch_consistency | atomic writeAll/readAll |
| slots_seqlock_stress | 200k batches (i,i+1,i+2) with concurrent reader — **0 torn reads** |
| slots_latest_wins | last complete batch visible |
| ring_create_and_capacity | `mode:"ring"` creation, capacity, `ringAvailable`/`ringFree` |
| ring_write_read_fifo | basic FIFO write+read |
| ring_fail_on_full_never_drops | partial fail-on-full write — 0 = no space, never a silent drop |
| ring_wraparound | circular buffer wraparound |
| ring_access_gating | `ringWrite`/`ringRead` gating by the `access` decl |
| ring_reset_discards_pending | reset empties the ring |
| ring_plain_region_has_no_ring_semantics | `plain` region exposes no ring ops |
| qjs_attach_and_slots_from_js | complete JS API over real runtime; dispose → exception |
| qjs_two_runtimes_share_region | two JSRuntimes (two heaps) share a region — the Hermes↔worklet channel model |
| qjs_capability_denied_throws | denied attach throws `shared_memory_access_denied` in JS |
| qjs_projection_keeps_region_alive | registry release + live projection + GC |
| qjs_ring_from_js | `attachSharedRing` from real JS: write/read/available/free/capacity |
| qjs_ring_wraparound_js | ring wraparound observed from JS + `ringWait` timeout |
| cas_exchange_and_fail | CAS: exchange, mismatch, bounds, read-only (ADR-0113) |
| cas_version_only_on_exchange | the seq version only advances on real exchange |
| wait_version_wakes_on_write | `waitVersion` woken by `slots::write` |
| wait_version_timeout | `waitVersion` returns the same version on expiry |
| explicit_notify_wakes_waiters | `notify` wakes without writing (same version) |
| ring_wait_data | `ringWait` woken by `ring::write`, 0 when empty |
| bytes_roundtrip | raw writeBytes/readBytes + bounds + access |
| string_roundtrip | `[u32][utf8]` roundtrip, corrupt prefix, doesn't-fit |
| struct_roundtrip | `[f64,i32,u8,str]` roundtrip + incompatible layout |
| bytes_seqlock_consistency | 100k structs under stress — 0 torn reads |
| qjs_sync_projection_from_js | complete ADR-0113 JS projection: cas/wait/buffer/bytes/string/struct |

Hermes adapter: `cesm_hermes_compile_check` compiles `RegionObject`/
`SharedMemoryObject`/`installElurSharedMemory` against the vendored
`jsi/jsi.h` (there is no linkable libhermes on x86).

## Other executed levels (2026-10-01)

- `bun run typecheck` — clean.
- `bun run test` (vitest) — `test-shared-memory.test.ts` +
  `test-native-module.test.ts` green.
- `bun run test:parity` — 66/66 runs (33 × qjs + hermes), including
  `shared-memory.js` (null fallback + ABI 7 manifest validation
  with `attachSharedRing` exposed).
- `cd targets/android && ./gradlew assembleDebug` — BUILD SUCCESSFUL,
  both ABIs (arm64-v8a, x86_64) with both bridges linking the core.

## Known limitations

- Real Hermes runtime not tested on host (no x86 libhermes); the
  JSI projection is symmetric to the QuickJS one and compile-checks,
  but final verification is on device.
- The CESM ring has no on-device verification yet: the JNI
  `cesmRingWrite`/`cesmRingRead` compiles and links in both bridges,
  and the semantics are covered by the host tests — the device run
  is tracked in `docs/PENDIENTES.md` §2. The ring's first production
  consumer will be the binary codec (`elur.binary-codec`, ADR-0106)
  when a module adopts it; the `plain` mode does have a real consumer
  via UIThreadRunner (ADR-0087 §cesm).
- Race between `JS_NewClassID` and per-runtime registration resolved
  with per-runtime `Env` (see QuickJsAdapter.h) — found by a test crash.
