// Parse "ctrl+shift+t" style key combinations into nut-js Key values.
import nut from "@nut-tree-fork/nut-js";

const { Key } = nut;

const ALIASES = {
  ctrl: "LeftControl", control: "LeftControl",
  shift: "LeftShift",
  alt: "LeftAlt", option: "LeftAlt", opt: "LeftAlt",
  cmd: "LeftCmd", command: "LeftCmd",
  meta: "LeftMeta", super: "LeftSuper", win: "LeftWin", windows: "LeftWin",
  enter: "Enter", return: "Return",
  esc: "Escape", escape: "Escape",
  del: "Delete", delete: "Delete", backspace: "Backspace",
  tab: "Tab", space: "Space", spacebar: "Space",
  up: "Up", down: "Down", left: "Left", right: "Right",
  arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right",
  pageup: "PageUp", pgup: "PageUp", pagedown: "PageDown", pgdn: "PageDown",
  home: "Home", end: "End", insert: "Insert", ins: "Insert",
  capslock: "CapsLock", printscreen: "Print", prtsc: "Print", menu: "Menu",
  "-": "Minus", "=": "Equal", ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon",
  "'": "Quote", "[": "LeftBracket", "]": "RightBracket", "\\": "Backslash", "`": "Grave",
  volumeup: "AudioVolUp", volumedown: "AudioVolDown", mute: "AudioMute",
};

const BY_LOWER = Object.fromEntries(
  Object.keys(Key).filter((k) => isNaN(Number(k))).map((k) => [k.toLowerCase(), k]));

function keyName(token) {
  const tok = token.trim().toLowerCase();
  if (ALIASES[tok]) return ALIASES[tok];
  if (/^[a-z]$/.test(tok)) return tok.toUpperCase();
  if (/^[0-9]$/.test(tok)) return "Num" + tok;
  return BY_LOWER[tok];
}

export function parseCombo(combo) {
  const keys = combo.split("+").filter((x) => x.trim() !== "").map((tok) => {
    const name = keyName(tok);
    if (!name || Key[name] === undefined) {
      throw new Error(`Unknown key "${tok}" in "${combo}". Examples: enter, esc, tab, ctrl+c, cmd+space, alt+f4, f5, pagedown.`);
    }
    return Key[name];
  });
  if (!keys.length) throw new Error(`Empty key combination "${combo}".`);
  return keys;
}
