// Fixture negativo (V16): imprime el marcador y LUEGO crashea async.
// qjs: exit!=0 → FAIL. Hermes: el CLI no reporta la rechazada y sale 0
// — LIMITACIÓN DOCUMENTADA: el marcador es "último acto"; un test que
// miente sobre su finalización no lo detecta ningún harness sin
// tracking de rechazadas a nivel engine (no existe en hermes CLI).
Promise.resolve().then(function () {
    print("PARITY-END fail-after-marker passed=1 failed=0");
    throw new Error("crash post-marcador — qjs lo caza por exit code");
});
