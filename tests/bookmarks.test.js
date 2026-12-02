import assert from "node:assert/strict";
import { test } from "node:test";
import { addBookmark, nextName, normalizeBookmarks, removeBookmark, renameBookmark } from "../src/core/bookmarks.js";

const camera = { center: [-90.1848123456, 32.2988], zoom: 9.25, bearing: 12.34, pitch: 0 };

test("bookmarks are added, named, renamed and removed", () => {
  let list = addBookmark([], camera);
  assert.deepEqual(list, [{ id: "b1", name: "Bookmark 1", center: [-90.184812, 32.2988], zoom: 9.25, bearing: 12.3, pitch: 0 }]);
  list = addBookmark(list, { center: [-89, 31], zoom: 12 }, "  Hattiesburg  ");
  assert.equal(list[1].name, "Hattiesburg");
  assert.equal(nextName(list), "Bookmark 2");
  list = renameBookmark(list, "b1", "Jackson");
  assert.equal(list[0].name, "Jackson");
  assert.equal(renameBookmark(list, "b1", "   ")[0].name, "Jackson");
  list = removeBookmark(list, "b1");
  assert.deepEqual(list.map((b) => b.id), ["b2"]);
  // A new id never repeats one still in the list.
  assert.equal(addBookmark(list, camera).at(-1).id, "b3");
  assert.throws(() => addBookmark([], { center: [0, 100], zoom: 3 }));
});

test("saved bookmarks are cleaned up", () => {
  assert.deepEqual(normalizeBookmarks(null), []);
  const saved = [
    { id: "a", name: "Keep", center: [-90, 32], zoom: 30, pitch: 99 },
    { id: "a", name: "Same id", center: [-90, 32], zoom: 5 },
    { id: "c", name: "No zoom", center: [-90, 32] },
    { name: "No id", center: [-90, 32], zoom: 5 },
    { id: "d", center: ["x", 32], zoom: 5 },
  ];
  assert.deepEqual(normalizeBookmarks(saved), [{ id: "a", name: "Keep", center: [-90, 32], zoom: 24, bearing: 0, pitch: 85 }]);
});
