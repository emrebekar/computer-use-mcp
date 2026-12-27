import { test } from "node:test";
import assert from "node:assert/strict";
import nut from "@nut-tree-fork/nut-js";
import { parseCombo } from "../src/keys.mjs";

const { Key } = nut;

test("parses modifiers, letters, digits and named keys", () => {
  assert.deepEqual(parseCombo("ctrl+c"), [Key.LeftControl, Key.C]);
  assert.deepEqual(parseCombo("Cmd+Shift+T"), [Key.LeftCmd, Key.LeftShift, Key.T]);
  assert.deepEqual(parseCombo("alt+f4"), [Key.LeftAlt, Key.F4]);
  assert.deepEqual(parseCombo("enter"), [Key.Enter]);
  assert.deepEqual(parseCombo("ctrl+1"), [Key.LeftControl, Key.Num1]);
  assert.deepEqual(parseCombo("pagedown"), [Key.PageDown]);
  assert.deepEqual(parseCombo(" ctrl + / "), [Key.LeftControl, Key.Slash]);
});

test("rejects unknown or empty keys with a helpful message", () => {
  assert.throws(() => parseCombo("ctrl+banana"), /Unknown key "banana"/);
  assert.throws(() => parseCombo("+++"), /Empty key combination/);
});
