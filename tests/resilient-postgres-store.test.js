const test = require("node:test");
const assert = require("node:assert");
const ResilientKeyvPostgres = require("../src/modules/resilient-postgres-store");

// Point at a closed port so the very first connection attempt fails.
test("a failed first connection does not poison later queries", async () => {
  const store = new ResilientKeyvPostgres({
    uri: "postgresql://localhost:1/none",
    table: "resilience_test",
  });
  store.on("error", () => {});

  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(store.get("key"), (error) => {
      assert.doesNotMatch(error.message, /query is not a function/);
      return true;
    });
  }
});
