#!/usr/bin/env bash
# Compila native/layout-oracle a yoga_oracle.wasm usando wasi-sdk (ADR-0231).
# Requiere WASI_SDK_PREFIX (ej. /opt/wasi-sdk).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WASI_SDK="${WASI_SDK_PREFIX:-/opt/wasi-sdk}"

if [[ ! -f "$WASI_SDK/share/cmake/wasi-sdk.cmake" ]]; then
  echo "[elur] wasi-sdk no encontrado en $WASI_SDK (exporta WASI_SDK_PREFIX)" >&2
  exit 1
fi

cmake -S "$SCRIPT_DIR" -B "$SCRIPT_DIR/build-wasm" \
  -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK/share/cmake/wasi-sdk.cmake" \
  -DCMAKE_BUILD_TYPE=Release \
  -DELUR_BUILD_WASM=ON

cmake --build "$SCRIPT_DIR/build-wasm" --parallel
mkdir -p "$SCRIPT_DIR/prebuilt/wasm"
cp "$SCRIPT_DIR/build-wasm/yoga_oracle.wasm" "$SCRIPT_DIR/prebuilt/wasm/yoga_oracle.wasm"
echo "[elur] yoga_oracle.wasm listo en $SCRIPT_DIR/prebuilt/wasm/yoga_oracle.wasm"
