import { test } from "node:test";
import assert from "node:assert/strict";
import { SUPPORTED_LOCALES, resolveLocale, detectLang, createI18n } from "../src/i18n.mjs";

test("resolveLocale normalizes OS/POSIX tags and Chinese variants", () => {
  assert.equal(resolveLocale("tr_TR.UTF-8"), "tr");
  assert.equal(resolveLocale("de-DE@euro"), "de");
  assert.equal(resolveLocale("pt_BR"), "pt");
  assert.equal(resolveLocale("zh_TW.UTF-8"), "zh-tw");
  assert.equal(resolveLocale("zh-Hant-HK"), "zh-tw");
  assert.equal(resolveLocale("zh_CN.UTF-8"), "zh");
  assert.equal(resolveLocale("C.UTF-8"), null);
  assert.equal(resolveLocale("POSIX"), null);
  assert.equal(resolveLocale("xx-YY"), null);
});

test("detectLang honors COMPUTER_USE_LANG > POSIX env > Intl locale > en fallback", () => {
  assert.equal(detectLang({ COMPUTER_USE_LANG: "ja", LANG: "de_DE.UTF-8" }, "tr-TR"), "ja");
  assert.equal(detectLang({ LC_ALL: "fr_FR.UTF-8" }, "en-US"), "fr");
  assert.equal(detectLang({ LANG: "C.UTF-8" }, "es-ES"), "es");
  assert.equal(detectLang({}, "ko-KR"), "ko");
  assert.equal(detectLang({}, "xx-ZZ"), "en");
});

test("every supported locale renders complete UI strings and action labels without raw placeholders", () => {
  assert.ok(SUPPORTED_LOCALES.length >= 16);
  const sampleCalls = [
    ["screenshot", {}],
    ["click", { x: 120, y: 240, button: "right", clicks: 2 }],
    ["move_mouse", { x: 50, y: 60 }],
    ["drag", { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }],
    ["scroll", { direction: "down", amount: 5 }],
    ["type_text", { text: "hello world" }],
    ["press_keys", { keys: "ctrl+s", repeat: 2 }],
    ["cursor_position", {}],
    ["wait", { seconds: 3 }],
  ];
  for (const loc of SUPPORTED_LOCALES) {
    const { lang, t, formatAction } = createI18n({ COMPUTER_USE_APP: "Claude", COMPUTER_USE_LANG: loc }, "en-US");
    assert.equal(lang, loc);
    for (const key of ["banner", "stop", "hudTitle", "failsafeHint", "actionsUnit", "notifyTitle", "notifyStart", "notifyStopped", "resumeTitle", "resumeQuestion", "reasonLabel", "allow", "deny"]) {
      assert.ok(t[key] && t[key].length > 0, `${loc}.${key} empty`);
      assert.doesNotMatch(t[key], /\{[a-z0-9_]+\}/i, `${loc}.${key} unresolved placeholder: ${t[key]}`);
    }
    assert.ok(t.banner.includes("Claude"), `${loc}.banner missing app name`);
    for (const [name, args] of sampleCalls) {
      const out = formatAction(name, args);
      assert.ok(out && out.length > 0, `${loc}.act.${name} empty`);
      assert.doesNotMatch(out, /\{[a-z0-9_]+\}/i, `${loc}.act.${name} unresolved placeholder: ${out}`);
    }
  }
});
