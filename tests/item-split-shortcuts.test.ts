import assert from "node:assert/strict";
import test from "node:test";
import { itemSplitShortcut } from "../lib/item-split-shortcuts";
import { type DraftItem } from "../lib/model";

const roster = [{ id: "alice", name: "Alice" }, { id: "ben", name: "Ben" }];
const above: DraftItem = { id: "above", name: "Starter", amount: 700, members: ["alice", "ben"], percentages: { alice: 20, ben: 80 } };
const target: DraftItem = { id: "target", name: "Main", amount: 1200, members: ["alice", "ben"], quantity: { total: 2 } };
const draft = [above, target];

test("Only this person changes allocation only, clears stale split maps, and keeps price and quantity", () => {
  const changed = itemSplitShortcut(draft, "above", roster, { only: "ben" });
  assert.deepEqual(changed[0], { ...above, members: ["ben"], percentages: undefined, units: undefined, splitMode: "custom" });
  assert.strictEqual(changed[1], target);
  assert.equal(changed.reduce((total, item) => total + (item.amount ?? 0), 0), 1900);
  assert.strictEqual(itemSplitShortcut(draft, "above", roster, { only: "unknown" }), draft);
});

test("Copy from above uses current valid split, not the previous receipt price or evidence", () => {
  const result = itemSplitShortcut(draft, "target", roster, { previous: true });
  assert.deepEqual(result[1], { ...target, percentages: above.percentages, units: undefined, splitMode: "custom" });
  assert.notEqual(result[1].percentages, above.percentages);
  assert.strictEqual(result[0], above);
  assert.strictEqual(itemSplitShortcut(draft, "above", roster, { previous: true }), draft);
  const invalid = [{ ...above, percentages: { alice: 10, ben: 10 } }, target];
  assert.strictEqual(itemSplitShortcut(invalid, "target", roster, { previous: true }), invalid);
});

test("Copy preserves exact unit weights only when printed quantities agree", () => {
  const weighted = { ...above, percentages: undefined, quantity: { total: 3 }, units: { total: 3, allocations: { alice: 1, ben: 2 } } };
  const incompatible = [weighted, target];
  assert.strictEqual(itemSplitShortcut(incompatible, "target", roster, { previous: true }), incompatible);
  const compatible = [weighted, { ...target, quantity: { total: 3, label: "pieces" } }];
  const result = itemSplitShortcut(compatible, "target", roster, { previous: true });
  assert.deepEqual(result[1].units, weighted.units);
  assert.notEqual(result[1].units?.allocations, weighted.units.allocations);
  assert.deepEqual(result[1].quantity, { total: 3, label: "pieces" });
});
