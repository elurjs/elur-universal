# CESM — CrossEngineSharedMemory

**Platform-agnostic and engine-agnostic** native service for sharing
memory regions between JS engines/contexts without per-datum
serialization. Implements the minimal subset of the CESM operational
specification (Appendix G of `spec/ARCHITECTURE-SPEC.md`) that worklets
need — decision and limits in ADR-0055.

## Location and boundaries

```
native/cesm/
  core/        # Region, Core (registry + handles + capability gate),
               # Slots (latest-value seqlock), EngineAdapter, Types
  adapters/
    quickjs/   # C API quickjs-ng — any platform
    hermes/    # JSI — Android and iOS alike
  tests/       # standalone host harness (x86), see tests/README.md
```

The core **includes** no engine or platform headers. The adapters know
their engine but not the platform. The platform glue (JNI, host
enablement) lives in `targets/<p>/` — Android is today the only host
with its own C++ side; web does not consume CESM (single engine).

## What it implements

- `plain` latest-value regions: `{ seq u64, slots f64[N] }` with
  seqlock — lock-free reading with retry, writing serialized per
  region mutex, atomic batches (`readAll`/`writeAll` see the complete
  batch or the previous one, never a mix).
- `ring` regions (ADR-0105): **SPSC** byte ring — partial fail-on-full
  `ringWrite` (0 = no space, never a silent drop), FIFO `ringRead`
  with wraparound, `ringAvailable`/`ringFree`/`ringCapacity`.
  JS facade: `attachSharedRing(name)`. Hosts streams and the
  `elur.binary-codec` binary codec (ADR-0106); the `cesm.create` ctl
  creates them on demand without declaring them in the manifest.
- Opaque `u64` handles; JS projections retain a `shared_ptr` — the
  region survives `releaseRegion` while a projection is alive.
- Host-injected capability gate (`setCapabilityGate`); without a
  gate → everything denied (opt-in, closed default).
- Identical JS projection on both engines:
  `ElurSharedMemory.attach(name)` → `{get,set,readAll,writeAll,version,dispose}` + extended projection ADR-0113 (`cas`/`waitVersion`/`notify`/`buffer`/`writeBytes`/`readBytes`/`writeString`/`readString`/`writeStruct`/`readStruct`; `ringWait` on ring).
- DOM-free JS facade in `src/native/sharedMemory.ts`:
  `attachSharedRegion` returns `null` if the host does not offer CESM →
  the caller uses the serialized fallback (mandatory fallback rule —
  Appendix G.5/G.6 of the spec).
- Module contract: `NativeModuleDef.sharedMemory` +
  `SHARED_MEMORY_CAPABILITY` (`NATIVE_ABI_VERSION` 7 — ring since v6, extended projection since v7,
  plain since v2).

## Continuous events channel (applied on Android)

The host writes slots (`cesmWrite`) and sends the envelope with the
`{"$cesm":region,"keys":[...]}` marker; `resolveSharedMarker` rebuilds
the same data object as the JSON fallback. Applied to per-node scroll
(`{y,vh[,ty]}`) and `select` (`{start,end}`). Without CESM → the same
JSON as always (fallback rule). Detail in ADR-0055.

## Extended projection (ADR-0113, NATIVE_ABI 7)

Over `plain` regions, in addition to `get/set/readAll/writeAll/version`:

- `cas(i, expected, v)` → bool — CAS by f64 bits; the version only
  advances if the exchange happens.
- `waitVersion(v, timeoutMs)` → version — sleeps the calling thread
  until the version changes or the timeout expires (workers, not the
  main thread).
- `notify()` → wakes waiters without writing.
- `buffer()` → zero-copy `ArrayBuffer` over the region — **no seqlock**
  (byte-by-byte access is not atomic; `version()` is the guard).
- `writeBytes`/`readBytes(offset, …)` — raw seqlock-checked ranges.
- `writeString`/`readString(offset, …)` — `[u32 len LE][utf8]`.
- `writeStruct`/`readStruct(offset, layout, …)` — declarative layout
  `["f64","i32","u8","str"]`, sequential little-endian.

Over `ring`: `ringWait(timeoutMs)` → readable bytes when waking
(0 = timeout) — the consumer avoids polling; the producer notifies on
every `ringWrite`.

The consuming worklet runner already exists — UIThreadRunner reads
workletSafe regions from the UI thread (ADR-0087 §cesm, `worklet(…, {cesm})`);
the ring's **streaming profile** (sizes, per-frame backpressure)
is validated with the first consuming module.

## Usage from a native host

```cpp
elur::cesm::Core core;
core.setCapabilityGate(myGate, ctx);          // host decides per requester
core.createRegion("anim.progress", 64, {.workletSafe = true}, "mod", &err);
// engine A (producer):  installElurSharedMemory(ctxA, core, "mod", &envA);
// engine B (worklet):   installElurSharedMemory(ctxB, core, "wk", &envB);
```

Android: `ElurBridge{,Hermes}.cesmSetEnabled(true)` +
`cesmCreateRegion(name, bytes, workletSafe)` / `cesmRelease(handle)`.
