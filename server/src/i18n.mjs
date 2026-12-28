// Minimal UI strings for the on-screen indicator, live action widget and dialogs.
const APP = (process.env.COMPUTER_USE_APP || "AI Agent").trim() || "AI Agent";

const STRINGS = {
  en: {
    banner: `${APP} is controlling your screen`,
    stop: "Stop",
    hudTitle: "LIVE ACTIONS",
    failsafeHint: "Corner (0,0) to stop",
    actionsUnit: "actions",
    notifyTitle: `${APP} computer use`,
    notifyStart: "The AI agent started controlling your mouse, keyboard and screen. Press Stop or move the mouse to the top-left corner to stop it.",
    notifyStopped: "Computer use stopped. The agent can no longer control your screen until you allow it again.",
    resumeTitle: `${APP} computer use`,
    resumeQuestion: "The AI agent wants to resume controlling your mouse, keyboard and screen.",
    reasonLabel: "Reason",
    allow: "Allow",
    deny: "Deny",
    actions: {
      screenshot: () => "Taking screenshot",
      click: (a) => `${a.clicks > 1 ? a.clicks + "x " : ""}${a.button || "left"} click (${a.x}, ${a.y})`,
      move_mouse: (a) => `Move mouse (${a.x}, ${a.y})`,
      drag: (a) => `Drag (${a.from_x}, ${a.from_y}) -> (${a.to_x}, ${a.to_y})`,
      scroll: (a) => `Scroll ${a.direction} (${a.amount || 3})`,
      type_text: (a) => `Type "${clip(a.text)}"`,
      press_keys: (a) => `Keys: ${a.keys}${a.repeat > 1 ? " x" + a.repeat : ""}`,
      cursor_position: () => "Read cursor position",
      wait: (a) => `Wait ${a.seconds}s`,
    },
  },
  tr: {
    banner: `${APP} ekranınızı kontrol ediyor`,
    stop: "Durdur",
    hudTitle: "CANLI İŞLEMLER",
    failsafeHint: "Sol üst (0,0) = Durdur",
    actionsUnit: "işlem",
    notifyTitle: `${APP} bilgisayar kullanımı`,
    notifyStart: "Yapay zeka ajanı farenizi, klavyenizi ve ekranınızı kontrol etmeye başladı. Durdurmak için Durdur'a basın veya fareyi sol üst köşeye götürün.",
    notifyStopped: "Bilgisayar kullanımı durduruldu. Siz tekrar izin verene kadar ajan ekranınızı kontrol edemez.",
    resumeTitle: `${APP} bilgisayar kullanımı`,
    resumeQuestion: "Yapay zeka ajanı farenizi, klavyenizi ve ekranınızı tekrar kontrol etmek istiyor.",
    reasonLabel: "Gerekçe",
    allow: "İzin ver",
    deny: "Reddet",
    actions: {
      screenshot: () => "Ekran görüntüsü alınıyor",
      click: (a) => `${a.clicks > 1 ? a.clicks + "x " : ""}Tıklandı (${a.x}, ${a.y})`,
      move_mouse: (a) => `Fare taşındı (${a.x}, ${a.y})`,
      drag: (a) => `Sürükle (${a.from_x}, ${a.from_y}) -> (${a.to_x}, ${a.to_y})`,
      scroll: (a) => `Kaydır: ${a.direction} (${a.amount || 3})`,
      type_text: (a) => `Yazılıyor: "${clip(a.text)}"`,
      press_keys: (a) => `Tuş: ${a.keys}${a.repeat > 1 ? " x" + a.repeat : ""}`,
      cursor_position: () => "İmleç konumu okunuyor",
      wait: (a) => `Bekleniyor (${a.seconds} sn)`,
    },
  },
};

function clip(text = "", max = 28) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

function detectLang() {
  const forced = (process.env.COMPUTER_USE_LANG || "").toLowerCase();
  if (STRINGS[forced]) return forced;
  const locale = (Intl.DateTimeFormat().resolvedOptions().locale || "").toLowerCase();
  const base = locale.split("-")[0];
  return STRINGS[base] ? base : "en";
}

export const t = STRINGS[detectLang()];

export function formatAction(name, args = {}) {
  const fn = t.actions[name];
  return fn ? fn(args) : name;
}
