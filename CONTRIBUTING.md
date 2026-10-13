# Contribuir a Elur Universal

## Licencia de las contribuciones

El proyecto está bajo **Apache License 2.0** (`LICENSE`). Según su
cláusula 5, cualquier contribución que envíes se entiende aportada bajo
los mismos términos, salvo que declares explícitamente otra cosa.

Además pedimos el **Developer Certificate of Origin (DCO) 1.1**: firma
cada commit con `git commit -s` (añade el trailer
`Signed-off-by: Nombre <correo>`). Con esa firma certificas el texto
completo de <https://developercertificate.org/>:

```text
Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

El `Signed-off-by` es del **autor humano** del commit — no es un
trailer de herramienta; no añadas trailers de agentes ni de bots.

## Cambios de contrato

Si el cambio toca un contrato (IR, Display List ABI, wire, vocabulario
de eventos, NavState, manifiesto de módulos, ABI de host), el proceso
es el de `AGENTS.md`: ADR nuevo en `docs/adr/` + bump de la constante
de versión correspondiente + tests. Los ADRs son el RFC del proyecto:
propón el cambio discutiendo el ADR, no el código solo.

## Verificación antes de enviar

```bash
bun run typecheck
bun run test
bun run test:parity
bun run test:tck          # qjs + hermes; con --host además el host real
bun cli/check-doc-sync.mjs --check
```

Toda feature nueva lleva test unitario y, si es DOM-free, el mismo test
en `tests/parity` bajo QuickJS-ng.
