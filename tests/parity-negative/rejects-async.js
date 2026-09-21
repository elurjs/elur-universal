// Fixture negativo del harness (V16): rechazo async sin marcador.
// Bajo Hermes este throw sale 0 en silencio — el runner debe FAIL por
// ausencia de PARITY-END, no por exit code.
Promise.resolve().then(function () {
    throw new Error("rechazo async deliberado — nunca imprime PARITY-END");
});
