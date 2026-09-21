// test-router-quickjs.js
// QuickJS-ng parity test: same router behavior as vitest.
//
// Corre con:
//   ./quickjs/build/qjs --std -I node_modules/.cache/elurSignals.js \
//     -I node_modules/.cache/elurRouter.js scripts/test-router-quickjs.js
//
// elurSignals.js y elurRouter.js se cargan via -I (include) antes de este script.
// Expone signal, effect, batch, computed, untrack, Signal, createRouter, etc. en globalThis.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) {
        passed++;
    } else {
        failed++;
        console.log("FAIL: " + msg);
    }
}

function assertEq(actual, expected, msg) {
    if (actual === expected) {
        passed++;
    } else {
        failed++;
        console.log("FAIL: " + msg + " — expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
    }
}

// Test routes
var routes = defineRoutes([
    { path: "/" },
    { path: "/items/:id" },
    { path: "/items" },
    { path: "/users/:userId/posts/:postId" },
    { path: "*" }
]);

var compiled = compileRoutes(routes);

// Matcher tests
var match1 = matchUrl("/items/42", compiled);
assert(match1 !== undefined, "matchUrl /items/42 should match");
assertEq(match1.path, "/items/:id", "matchUrl path");
assertEq(match1.params.id, "42", "matchUrl params.id");

var match2 = matchUrl("/items", compiled);
assertEq(match2.path, "/items", "literal wins over param");

var match3 = matchUrl("/random/deep/path", compiled);
assertEq(match3.path, "*", "wildcard catches unmatched");
assertEq(match3.params["*"], "random/deep/path", "wildcard captures rest as string");

var match4 = matchUrl("/users/123/posts/456", compiled);
assertEq(match4.params.userId, "123", "multi-param userId");
assertEq(match4.params.postId, "456", "multi-param postId");

// Router push/pop tests
resetEntryCounter();

var routerRoutes = defineRoutes([
    { path: "/" },
    { path: "/items/:id", parent: "/" },
    { path: "/settings" },
    { path: "/login" },
    { path: "*", redirect: "/" }
]);

var shells = defineShells([
    { id: "main-tabs", kind: "tabs", tabs: [{ id: "home", label: "Inicio" }] }
]);

var nullAdapter = {
    start: function (emit) { },
    onCommit: function (entry, action) { },
    revert: function (url) { },
    dispose: function () { }
};

var router = createRouter({ routes: routerRoutes, shells: shells });
router.connect(nullAdapter);

// push /items/42 → stack sintetico [/, /items/42]
router.push("/items/42").then(function () {
    assertEq(router.current.value.path, "/items/:id", "push sets current path");
    assertEq(router.current.value.params.id, "42", "push sets params.id");
    assertEq(router.stack.value.length, 2, "push builds synthetic stack");
    assert(router.canPop.value, "canPop after push to child with parent");

    // pop → back to /
    router.pop().then(function () {
        assertEq(router.current.value.path, "/", "pop restores parent");
        assertEq(router.stack.value.length, 1, "pop reduces stack");

        // back with no destination → false
        router.back().then(function (result) {
            assertEq(result, false, "back returns false when canPop is false");

            // redirect test
            router.push("/nonexistent").then(function () {
                assertEq(router.current.value.path, "/", "redirect declarativo redirige a /");

                // guard test
                router.beforeEach(function () { return false; });
                router.push("/settings").then(function () {
                    assertEq(router.current.value.path, "/", "guard cancela navegacion");

                    // Results
                    console.log("\n=== QuickJS Parity Test Results ===");
                    console.log("Passed: " + passed);
                    console.log("Failed: " + failed);
                    console.log("Total:  " + (passed + failed));
                    console.log("PARITY-END router passed=" + passed +
                        " failed=" + failed);
                    if (failed > 0) {
                        std.exit(1);
                    }
                });
            });
        });
    });
});
