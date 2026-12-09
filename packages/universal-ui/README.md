# `@elurjs/universal-ui`

Universal multiplatform Design System for **Elur Universal** (iOS, Android, Web, Linux GTK4, Windows) built on:

- **Taffy 0.14** (`CSS Grid Level 1`, `LogicalEdges` + RTL, `display: "contents"`, `aspectRatio`, `baseline`, `contentSize`)
- **Semantic tokens (`light`/`dark`)** calibrated for WCAG 2.1 AA + automatic brand accent derivation
- **"Neutral in aesthetic, native in ergonomics"** via build-time `__ELUR_PLATFORM__` (`preset: "elur"` default, `preset: "adaptive"` optional)
- **Crisp geometric 24×24 vector icon pack** rendered via portable IR `canvas` (`path`/`svgPath`)
- **100% non-invasive A2UI v0.9/v1.0 integration:**
  - Level A: `createUniversalUiDesignAdapter()` elevates Google's standard 16-component A2UI basic catalog without touching the wire spec
  - Level B: `UNIVERSAL_UI_CATALOG_ID` (`https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json`) via Ed25519 `SignedCatalogManifest` + `CatalogRegistry`
