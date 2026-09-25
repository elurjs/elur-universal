// tests/semantics/corpus.js — corpus de semántica JS cross-engine (U19).
//
// Propósito: sondear construcciones cuya semántica difiere entre QuickJS-ng
// y Hermes (audit: `let` en for + closures → 3,3,3 sin block-scoping). El
// mismo archivo corre en tres lanes y `cli/run-semantics.mjs` compara la
// salida canónica:
//   qjs-source   — QuickJS ejecutando el source directo
//   hermes-source— hermes(clone) ejecutando HBC del source sin bajar
//   hermes-es5   — hermes ejecutando el source bajado a ES5 (path producción)
//   qjs-es5      — QuickJS sobre el ES5 bajado (detecta regresiones del lowering)
// Contrato: la lane de producción (hermes-es5) DEBE ser idéntica a
// qjs-source en cada probe; divergencias de hermes-source se reportan como
// tabla informativa que justifica (o no) cada categoría de lowering.
// El corpus es determinista: sin Date/Math.random/timing.

var out = [];
function probe(name, fn) {
  try { out.push(name + "=" + fn()); }
  catch (e) { out.push(name + "=THROW:" + (e && e.constructor ? e.constructor.name : typeof e)); }
}

// block scoping
probe("let-loop-closure", () => {
  var fns = [];
  for (let i = 0; i < 3; i++) fns.push(() => i);
  return fns.map(f => f()).join(",");
});
probe("let-loop-shadow", () => {
  var acc = [];
  for (let i = 0; i < 2; i++) { let i2 = i * 10; acc.push(i2); }
  return acc.join(",");
});
probe("let-tdz", () => {
  try { (function () { return tdzProbe; let tdzProbe = 1; })(); return "no-throw"; }
  catch (e) { return e instanceof ReferenceError ? "ref" : "other"; }
});
probe("const-bind", () => {
  const o = { x: 1 }; o.x = 2;            // mutar contenido: legal
  try { eval("const c_=1; c_=2"); return "reassign-ok"; }
  catch (e) { return "objmut=" + o.x + ",reassign=throw"; }
});
probe("const-tdz", () => {
  try { (function () { return ctdz; const ctdz = 1; })(); return "no-throw"; }
  catch (e) { return e instanceof ReferenceError ? "ref" : "other"; }
});
probe("block-fn", () => {
  function t() { var r; { function bf() { return 7; } r = typeof bf; } return r; }
  return t();
});

// destructuring / spread
probe("destr-obj-rest", () => {
  var { a, ...rest } = { a: 1, b: 2, c: 3 };
  return a + ":" + Object.keys(rest).join("");
});
probe("destr-arr", () => { var [x, , y = 9, ...z] = [1, 2, , 4, 5]; return [x, y, z.join("")].join("|"); });
probe("destr-nested", () => { var { p: { q = 5 } = {} } = {}; return q; });
probe("spread-call", () => Math.max(...[3, 9, 4]));
probe("spread-arr", () => [1, ...[2, 3], 4].join(""));
probe("spread-obj", () => { var o = { ...{ a: 1 }, ...{ b: 2 } }; return Object.keys(o).join(""); });

// iteración / generadores
probe("for-of-arr", () => { var s = ""; for (var c of "ab") s += c; return s; });
probe("gen-basic", () => { function* g() { yield 1; yield* [2, 3]; } var s = ""; for (var v of g()) s += v; return s; });
probe("gen-two-way", () => {
  function* g() { var x = yield 1; return x + 1; }
  var it = g(); it.next(); return it.next(41).value;
});
probe("iter-proto", () => {
  var it = { [Symbol.iterator]: function* () { yield 8; } };
  return [...it][0];
});
probe("map-set", () => {
  var m = new Map([[1, "a"]]); m.set(2, "b");
  var s = new Set([1, 1, 2]);
  return m.get(2) + ":" + s.size + ":" + [...m.keys()].join("");
});

// async
probe("async-await", () => "PENDING");   // resuelto en el bloque async final
probe("promise-chain", () => "PENDING");
probe("async-throw", () => "PENDING");

// clases
probe("class-super", () => {
  class B { constructor() { this.k = "b"; } who() { return "B"; } }
  class D extends B { who() { return "D>" + super.who(); } }
  return new D().who() + ":" + (new D() instanceof B);
});
probe("class-static", () => { class C { static make() { return new C(); } hi() { return 1; } } return C.make().hi(); });
probe("class-getter", () => { class C { get v() { return 3; } } return new C().v; });
probe("class-computed", () => { var k = "m1"; class C { [k]() { return 6; } } return new C().m1(); });

// sintaxis moderna
probe("opt-chain", () => { var o = { x: { y: 5 } }; return (o?.x?.y ?? 0) + "," + (o?.z?.y ?? 7); });
probe("nullish", () => (0 ?? 9) + "," + (null ?? 9) + "," + ("" ?? 9));
probe("arrow-this", () => {
  var o = { n: 4, f: function () { return (() => this.n)(); } };
  return o.f();
});
probe("default-params", () => { function f(a, b = a * 2) { return a + b; } return f(3); });
probe("rest-params", () => { function f(h, ...t) { return h + ":" + t.length; } return f("x", 1, 2); });
probe("template", () => { var n = 2; return `v${n * 3}`; });
probe("tagged-template", () => { function t(s, v) { return s[0] + "#" + v; } var x = 9; return t`a${x}b`; });
probe("shorthand", () => { var a = 1; var o = { a, m() { return 2; } }; return JSON.stringify({ a: o.a, m: o.m() }); });
probe("computed-prop", () => { var k = "d"; return ({ [k]: 1 }).d; });
probe("numeric-sep", () => 1_000 + 0x10 + 0b11);

// stdlib
probe("str-methods", () => "abc".padStart(5, "0") + "|" + " x ".trim() + "|" + "abab".replaceAll("a", "z"));
probe("arr-methods", () => [3, 1, 2].sort((a, b) => a - b).join("") + "|" + [1, 2].flatMap(x => [x, x]).join(""));
probe("object-static", () => Object.entries({ a: 1 }).length + ":" + Object.values({ b: 2 })[0] + ":" + ("a" in Object.assign({}, { a: 1 })));
probe("symbol-desc", () => { var s = Symbol("k"); var o = { [s]: 1 }; return o[s] + ":" + (typeof s); });
probe("proxy", () => { var p = new Proxy({ v: 1 }, { get: (t, k) => k === "v" ? t.v * 10 : undefined }); return p.v; });
probe("bigint", () => { try { return (10n ** 2n).toString(); } catch (e) { return "unavail"; } });
probe("regex-flag", () => "a1b2".replace(/\d/g, "#") + "|" + (/s/.test("s")) + "|" + "a.b".match(/a.b/s) != null);

// async probes (se resuelven al final, deterministas)
async function runAsync() {
  try {
    var r = await Promise.resolve(42);
    out = out.map(s => s === "async-await=PENDING" ? "async-await=" + r : s);
  } catch (e) { out = out.map(s => s === "async-await=PENDING" ? "async-await=THROW" : s); }
  try {
    var r2 = await Promise.resolve(1).then(v => v + 1).then(v => v * 10);
    out = out.map(s => s === "promise-chain=PENDING" ? "promise-chain=" + r2 : s);
  } catch (e) { out = out.map(s => s === "promise-chain=PENDING" ? "promise-chain=THROW" : s); }
  try {
    await Promise.reject(new TypeError("x"));
  } catch (e) {
    out = out.map(s => s === "async-throw=PENDING" ? "async-throw=" + e.constructor.name : s);
  }
  print("SEM-BEGIN|" + out.join("|") + "|SEM-END");
}
runAsync();
