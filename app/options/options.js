// 设置页：邮件提醒。访问 api.resend.com 是可选权限，打开邮件提醒、点保存时才申请（要用户点按钮触发）。
const RESEND_ORIGIN = "https://api.resend.com/*";
const $ = (id) => document.getElementById(id);
const $msg = $("msg");

const send = (msg) => new Promise((resolve) => {
  chrome.runtime.sendMessage(msg, (res) => {
    if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
    else resolve(res || { ok: false, error: "没有回应" });
  });
});

function say(text, kind = "") {
  $msg.textContent = text;
  $msg.className = `msg ${kind}`;
}

function fill(s) {
  $("enabled").checked = s.enabled;
  $("to").value = s.to.join(", ");
  $("from").value = s.from;
  $("api_key").value = "";
  $("api_key").placeholder = s.has_key ? "留空就用已保存的 key" : "re_…";
  $("key_hint").textContent = s.has_key ? `已保存：${s.key_hint}` : "";
}

async function load() {
  const r = await send({ type: "getEmailSettings" });
  if (!r.ok) return say(r.error, "err");
  fill(r.settings);
  if (r.settings.enabled && !r.permission) say("邮件提醒是开着的，但访问 api.resend.com 的权限没了：点一下保存重新允许。", "err");
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = { enabled: $("enabled").checked, api_key: $("api_key").value, to: $("to").value, from: $("from").value };
  if (input.enabled) {
    // 必须在点击事件里直接申请
    const granted = await chrome.permissions.request({ origins: [RESEND_ORIGIN] });
    if (!granted) return say("没有允许访问 api.resend.com，邮件提醒没打开。", "err");
  }
  const r = await send({ type: "saveEmailSettings", input });
  if (!r.ok) return say(r.error, "err");
  fill(r.settings);
  if (!input.enabled) await chrome.permissions.remove({ origins: [RESEND_ORIGIN] }).catch(() => {});
  say([input.enabled ? "已保存，邮件提醒已打开。" : "已保存，邮件提醒已关闭。", ...r.warnings].join("\n"), "ok");
});

$("test").addEventListener("click", async () => {
  $("test").disabled = true;
  say("发送中…");
  const r = await send({ type: "sendTestEmail" });
  $("test").disabled = false;
  if (r.ok) say(`测试邮件发出去了，去收件箱看看（也看看垃圾邮件）。`, "ok");
  else say(r.error, "err");
});

// —— 导出 / 导入（F6）——
const $dmsg = $("dmsg");
function dsay(text, kind = "") {
  $dmsg.textContent = text;
  $dmsg.className = `msg ${kind}`;
}

$("export").addEventListener("click", async () => {
  const r = await send({ type: "exportData" });
  if (!r.ok) return dsay(r.error, "err");
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 1)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `price-cart-清单-${stamp}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  dsay(`导出了 ${r.data.items.length} 个条目（在浏览器的下载文件夹里）。`, "ok");
});

$("import").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return dsay("文件太大了（最多 5MB）", "err");
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return dsay("这个文件不是 JSON", "err");
  }
  const r = await send({ type: "importData", data });
  if (!r.ok) return dsay(r.error, "err");
  const lines = [`导入了 ${r.added.length} 个条目${r.source === "webapp" ? "（来自网页版）" : ""}。`];
  if (r.skipped.length) {
    lines.push(`跳过 ${r.skipped.length} 个：`);
    for (const s of r.skipped.slice(0, 10)) lines.push(`· ${s.title}：${s.reason}`);
    if (r.skipped.length > 10) lines.push(`……还有 ${r.skipped.length - 10} 个`);
  }
  dsay(lines.join("\n"), r.added.length ? "ok" : "");
});

load();
