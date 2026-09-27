// tests/parity/i18n.js
// U20 — el perfil i18n produce salida idéntica a la referencia
// ECMA-402 en QuickJS-ng y Hermes: mismos datos + mismo JS = mismo
// string por locale (los motores embebidos no exponen Intl).
// Casos: tests/i18n/corpus.json congelados (espejo del unit test).
//
// Corre con: qjs --std -I elurI18n.js tests/parity/i18n.js

if (typeof console !== "undefined" && !console.error) console.error = console.log;

var passed = 0, failed = 0, results = [];
function assertEq(got, want, msg) {
    if (got === want) { passed++; }
    else { failed++; results.push("  FAIL: " + msg + " got=" + JSON.stringify(got) + " want=" + JSON.stringify(want)); }
}
function end() {
    results.forEach(function (r) { console.log(r); });
    console.log("PARITY-END i18n passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("FAILED");
}

var CORPUS_EPOCH = 1790346645000;
var CASES = [{"loc": "en-US", "key": "num:1234567.891", "want": "1,234,567.891"}, {"loc": "en-US", "key": "num:-1234.5", "want": "-1,234.5"}, {"loc": "en-US", "key": "num:0.5", "want": "0.5"}, {"loc": "en-US", "key": "pct:0.123", "want": "12%"}, {"loc": "en-US", "key": "cur:EUR:1234.5", "want": "€1,234.50"}, {"loc": "en-US", "key": "date:short", "want": "9/25/26"}, {"loc": "en-US", "key": "date:medium", "want": "Sep 25, 2026"}, {"loc": "en-US", "key": "date:long", "want": "September 25, 2026"}, {"loc": "en-US", "key": "date:full", "want": "Friday, September 25, 2026"}, {"loc": "en-US", "key": "time:short", "want": "2:30 PM"}, {"loc": "en-US", "key": "plural:0", "want": "other"}, {"loc": "en-US", "key": "plural:1", "want": "one"}, {"loc": "en-US", "key": "plural:2", "want": "other"}, {"loc": "en-US", "key": "plural:3", "want": "other"}, {"loc": "en-US", "key": "plural:5", "want": "other"}, {"loc": "en-US", "key": "plural:11", "want": "other"}, {"loc": "en-US", "key": "plural:100", "want": "other"}, {"loc": "es-ES", "key": "num:1234567.891", "want": "1.234.567,891"}, {"loc": "es-ES", "key": "num:-1234.5", "want": "-1234,5"}, {"loc": "es-ES", "key": "num:0.5", "want": "0,5"}, {"loc": "es-ES", "key": "pct:0.123", "want": "12 %"}, {"loc": "es-ES", "key": "cur:EUR:1234.5", "want": "1234,50 €"}, {"loc": "es-ES", "key": "date:short", "want": "25/9/26"}, {"loc": "es-ES", "key": "date:medium", "want": "25 sept 2026"}, {"loc": "es-ES", "key": "date:long", "want": "25 de septiembre de 2026"}, {"loc": "es-ES", "key": "date:full", "want": "viernes, 25 de septiembre de 2026"}, {"loc": "es-ES", "key": "time:short", "want": "14:30"}, {"loc": "es-ES", "key": "plural:0", "want": "other"}, {"loc": "es-ES", "key": "plural:1", "want": "one"}, {"loc": "es-ES", "key": "plural:2", "want": "other"}, {"loc": "es-ES", "key": "plural:3", "want": "other"}, {"loc": "es-ES", "key": "plural:5", "want": "other"}, {"loc": "es-ES", "key": "plural:11", "want": "other"}, {"loc": "es-ES", "key": "plural:100", "want": "other"}, {"loc": "ar-EG", "key": "num:1234567.891", "want": "١٬٢٣٤٬٥٦٧٫٨٩١"}, {"loc": "ar-EG", "key": "num:-1234.5", "want": "؜-١٬٢٣٤٫٥"}, {"loc": "ar-EG", "key": "num:0.5", "want": "٠٫٥"}, {"loc": "ar-EG", "key": "pct:0.123", "want": "١٢٪؜"}, {"loc": "ar-EG", "key": "cur:EUR:1234.5", "want": "‏١٬٢٣٤٫٥٠ €"}, {"loc": "ar-EG", "key": "date:short", "want": "٢٥‏/٩‏/٢٠٢٦"}, {"loc": "ar-EG", "key": "date:medium", "want": "٢٥‏/٠٩‏/٢٠٢٦"}, {"loc": "ar-EG", "key": "date:long", "want": "٢٥ سبتمبر ٢٠٢٦"}, {"loc": "ar-EG", "key": "date:full", "want": "الجمعة، ٢٥ سبتمبر ٢٠٢٦"}, {"loc": "ar-EG", "key": "time:short", "want": "٢:٣٠ م"}, {"loc": "ar-EG", "key": "plural:0", "want": "zero"}, {"loc": "ar-EG", "key": "plural:1", "want": "one"}, {"loc": "ar-EG", "key": "plural:2", "want": "two"}, {"loc": "ar-EG", "key": "plural:3", "want": "few"}, {"loc": "ar-EG", "key": "plural:5", "want": "few"}, {"loc": "ar-EG", "key": "plural:11", "want": "many"}, {"loc": "ar-EG", "key": "plural:100", "want": "other"}];

for (var ci = 0; ci < CASES.length; ci++) {
    var c = CASES[ci];
    var ld = LOCALE_DATA[c.loc];
    var parts = c.key.split(':');
    var got;
    if (parts[0] === 'num') got = formatNumber(parseFloat(parts[1]), ld);
    else if (parts[0] === 'pct') got = formatNumber(parseFloat(parts[1]), ld, { style: 'percent' });
    else if (parts[0] === 'cur') got = formatNumber(parseFloat(parts[2]), ld, { style: 'currency', currency: parts[1] });
    else if (parts[0] === 'date') got = formatDate(CORPUS_EPOCH, ld, { dateStyle: parts[1] });
    else if (parts[0] === 'time') got = formatDate(CORPUS_EPOCH, ld, { timeStyle: 'short' });
    else got = selectPlural(parseFloat(parts[1]), ld);
    assertEq(got, c.want, c.loc + ' ' + c.key);
}

// mensajes + matching en el engine embebido
var i18n = createI18nSync({
    requested: ['es-MX'],
    messages: { 'es-ES': { items: '{n, plural, one{# ítem} other{# ítems}}' } },
});
assertEq(i18n.locale(), 'es-ES', 'negotiate es-MX→es-ES');
assertEq(i18n.t('items', { n: 3 }), '3 ítems', 'plural en mensaje');
assertEq(i18n.dir(), 'ltr', 'dir es');
assertEq(createI18nSync({ requested: ['ar'] }).dir(), 'rtl', 'dir ar');
end();
