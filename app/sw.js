// service worker：只负责接线（chrome.* API ↔ lib/）。业务逻辑和测试都在 lib/。
import { RunInProgress, nextDailyAt, runCheck } from "./lib/check.js";
import { RESEND_ORIGIN, SETTINGS_KEY, createResendSender, plainEmail, publicSettings, validateEmailSettings } from "./lib/email.js";
import { createService } from "./lib/service.js";
import { createStore } from "./lib/store.js";
import { createClient } from "./lib/woolworths.js";

const area = chrome.storage.local;
const PACER_KEY = "pacer:woolworths";
const ALARM = "daily-check";
const CHECK_HOUR = 12; // 每天 12:00（本地时间）；Chrome 关着时错过的，下次启动马上补跑（X0 实测）

const store = createStore({ area });
const ww = createClient({
  fetch: (url, init) => fetch(url, init),
  state: {
    get: async () => (await area.get(PACER_KEY))[PACER_KEY],
    set: (value) => area.set({ [PACER_KEY]: value }),
  },
});
const service = createService({ store, ww });
const ready = store.migrate();

// —— 每日检查（F4）——
async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { when: nextDailyAt(Date.now(), CHECK_HOUR), periodInMinutes: 24 * 60 });
  }
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();

/** 发系统通知；创建成功返回 true（系统层面关掉了 Chrome 通知的话，这里仍会返回 true，看不出来）。 */
function notify({ id, title, message }) {
  return new Promise((resolve) => {
    chrome.notifications.create(id, {
      type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"), title, message, priority: 1,
    }, (createdId) => resolve(!chrome.runtime.lastError && !!createdId));
  });
}

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.tabs.create({ url: chrome.runtime.getURL("popup/popup.html") });
});

// —— 邮件提醒（个人用，设置页里打开）——
const resend = createResendSender({ fetch: (url, init) => fetch(url, init) });
const hasResendPermission = () => chrome.permissions.contains({ origins: [RESEND_ORIGIN] });

/** 每日检查用：没打开返回 null；发出去 {ok: true}；失败 {ok: false, error}。 */
async function sendEmail(email, idempotencyKey) {
  const s = await store.kvGet(SETTINGS_KEY);
  if (!s || !s.enabled) return null;
  if (!(await hasResendPermission())) return { ok: false, error: "没有访问 Resend 的权限，请在设置页重新打开邮件提醒" };
  try {
    await resend.send(s, email, idempotencyKey);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function getEmailSettings() {
  return { ok: true, settings: publicSettings(await store.kvGet(SETTINGS_KEY)), permission: await hasResendPermission() };
}

async function saveEmailSettings({ input }) {
  const r = validateEmailSettings(input || {}, await store.kvGet(SETTINGS_KEY));
  if (!r.ok) return r;
  if (r.settings.enabled && !(await hasResendPermission())) return { ok: false, error: "还没允许访问 api.resend.com" };
  await store.kvSet({ [SETTINGS_KEY]: r.settings });
  return { ok: true, warnings: r.warnings, settings: publicSettings(r.settings) };
}

async function sendTestEmail() {
  const s = await store.kvGet(SETTINGS_KEY);
  if (!s || !s.api_key || !s.to || !s.to.length) return { ok: false, error: "先保存 key 和收件邮箱" };
  if (!(await hasResendPermission())) return { ok: false, error: "还没允许访问 api.resend.com" };
  try {
    const id = await resend.send(s, plainEmail("price-cart 测试邮件", "邮件提醒设置好了。到价时会同时收到系统通知和这样一封邮件。"));
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const check = (reason) => ready.then(() => runCheck({ store, ww, notify, sendEmail, reason }));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  check("alarm").catch((e) => { if (!(e instanceof RunInProgress)) console.error("[price-cart] 每日检查出错", e); });
});

async function status() {
  const runs = (await store.kvGet("runs")) || [];
  const lock = await store.kvGet("run:lock");
  const alarm = await chrome.alarms.get(ALARM);
  return { ok: true, last_run: runs[runs.length - 1] || null, running: !!lock, next_at: alarm ? alarm.scheduledTime : null };
}

async function runNow() {
  try {
    return { ok: true, run: await check("manual") };
  } catch (e) {
    if (e instanceof RunInProgress) return { ok: false, error: e.message };
    throw e;
  }
}

// —— 消息 ——
const HANDLERS = {
  pageProduct: service.pageProduct,
  addItem: service.addItem,
  setTarget: service.setTarget,
  removeItem: service.removeItem,
  updateItem: service.updateItem,
  listView: service.listView,
  status,
  runCheck: runNow,
  getEmailSettings,
  saveEmailSettings,
  sendTestEmail,
  exportData: service.exportData,
  importData: service.importData,
};
// 邮件设置、导入导出只接插件自己的页面（设置页、清单页），不接商品页上的 content script
const EXTENSION_PAGES_ONLY = new Set(["getEmailSettings", "saveEmailSettings", "sendTestEmail", "exportData", "importData"]);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // 只接自己的 content script 和清单页（页面本身调不到 chrome.runtime.sendMessage，这里再确认一次）
  if (sender.id !== chrome.runtime.id || !msg || !HANDLERS[msg.type]) return false;
  if (EXTENSION_PAGES_ONLY.has(msg.type) && !(sender.url || "").startsWith(chrome.runtime.getURL(""))) return false;
  ready
    .then(() => HANDLERS[msg.type](msg))
    .then(reply, (e) => {
      console.error("[price-cart]", msg.type, e);
      reply({ ok: false, error: `出错了：${(e && e.message) || e}` });
    });
  return true; // 异步回复
});
