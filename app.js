"use strict";
const API = "https://api.deepseek.com/chat/completions";
const MODEL = "deepseek-flash";
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const store = {
  get: k => localStorage.getItem("pd." + k) || "",
  set: (k, v) => v ? localStorage.setItem("pd." + k, v) : localStorage.removeItem("pd." + k)
};

let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3000); }

/* ---------- 夜间模式：没点过按钮时跟着手机走 ---------- */
const systemDark = matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const dark = (store.get("theme") || (systemDark.matches ? "dark" : "light")) === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#12161C" : "#F2F4F6";
  $("theme").textContent = dark ? "日间" : "夜间";
}
$("theme").onclick = () => { store.set("theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark"); applyTheme(); };
systemDark.addEventListener("change", applyTheme);
applyTheme();

/* ---------- 本机数据库 ---------- */
let db;
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function openDb() {
  const r = indexedDB.open("peidu", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("meta", { keyPath: "id" });    // 书名、作者、读到哪
    r.result.createObjectStore("text", { keyPath: "id" });    // 正文
    r.result.createObjectStore("qa", { keyPath: "id", autoIncrement: true });
  };
  return req(r);
}
const os = (name, mode) => db.transaction(name, mode || "readonly").objectStore(name);
const all = name => req(os(name).getAll());
const get = (name, id) => req(os(name).get(id));
const put = (name, v) => req(os(name, "readwrite").put(v));
const del = (name, id) => req(os(name, "readwrite").delete(id));

/* ---------- 页面切换（手机返回键可用） ---------- */
let view = "shelf", book = null, sel = null;   // book = {meta, chapters}; sel = {para, text}
const views = { shelf: "vShelf", read: "vRead", log: "vLog", set: "vSet" };
function render(name) {
  view = name;
  for (const k in views) $(views[k]).hidden = k !== name;
  $("back").hidden = name === "shelf";
  $("toLog").hidden = name === "log" || name === "set";
  $("toSet").hidden = name === "log" || name === "set";
  $("title").textContent = name === "read" ? book.meta.title : { shelf: "陪读", log: "记录", set: "设置" }[name];
  $("bar").hidden = !(name === "read" && sel);
  if (name === "shelf") renderShelf();
  if (name === "log") renderLog();
  if (name === "set") renderKey();
  if (name === "read") requestAnimationFrame(restorePos);
  else scrollTo(0, 0);
}
function go(name) { history.pushState({ view: name }, ""); render(name); }
addEventListener("popstate", e => {
  $("sheet").hidden = true;
  const s = e.state || { view: "shelf" };
  if (s.view === "sheet") { render("read"); $("sheet").hidden = false; return; }
  render(s.view === "read" && !book ? "shelf" : s.view);
});
$("back").onclick = () => history.back();
$("toLog").onclick = () => { savePos(); go("log"); };
$("toSet").onclick = () => { savePos(); go("set"); };

/* ---------- 书架 ---------- */
async function renderShelf() {
  const books = (await all("meta")).sort((a, b) => b.at - a.at);
  const box = $("books"); box.replaceChildren();
  $("empty").hidden = books.length > 0;
  for (const m of books) {
    const row = el("div", "item");
    const open = el("button", "open");
    open.append(el("span", "", m.title), el("span", "small muted", [m.author, "读到第 " + (m.chap + 1) + " / " + m.chapCount + " 节"].filter(Boolean).join(" · ")));
    open.onclick = () => openBook(m.id);
    const rm = el("button", "", "删除");
    rm.onclick = async () => {
      if (!confirm("从手机里删除《" + m.title + "》？问答记录会保留。")) return;
      await del("meta", m.id); await del("text", m.id);
      if (book && book.meta.id === m.id) book = null;
      if (store.get("last") === m.id) store.set("last", "");
      renderShelf();
    };
    row.append(open, rm); box.append(row);
  }
}
$("file").onchange = async () => {
  const f = $("file").files[0]; $("file").value = "";
  if (!f) return;
  toast("正在读取…");
  try {
    const r = await parseBook(f);
    if (!r.chapters.length) throw new Error("bad");
    const id = r.title + "|" + f.size;
    const old = await get("meta", id);
    await put("text", { id, chapters: r.chapters });
    await put("meta", { id, title: r.title, author: r.author, chapCount: r.chapters.length, chap: old ? old.chap : 0, para: old ? old.para : 0, at: Date.now() });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    openBook(id);
  } catch (e) {
    console.error(e);
    toast(e.message === "old" ? "这个浏览器太旧，读不了 epub，请换 Chrome 或 Edge" : e.name === "QuotaExceededError" ? "手机空间不够，存不下" : "这个文件读不了，请用 epub 或 txt");
  }
};
async function openBook(id) {
  const meta = await get("meta", id), text = await get("text", id);
  if (!meta || !text) return toast("找不到这本书，请重新导入");
  meta.at = Date.now(); await put("meta", meta);
  book = { meta, chapters: text.chapters };
  store.set("last", id);
  const s = $("chap"); s.replaceChildren();
  book.chapters.forEach((c, i) => { const o = el("option", "", c.title); o.value = i; s.append(o); });
  renderChapter();
  go("read");
}

/* ---------- 阅读 ---------- */
function renderChapter() {
  const { meta, chapters } = book;
  meta.chap = Math.min(meta.chap, chapters.length - 1);
  $("chap").value = meta.chap;
  const box = $("paras"); box.replaceChildren();
  chapters[meta.chap].paras.forEach((p, i) => { const n = el("p", "para", p); n.dataset.i = i; box.append(n); });
  $("prev").disabled = meta.chap === 0;
  $("next").disabled = meta.chap === chapters.length - 1;
  select(null);
}
function restorePos() {
  const n = $("paras").children[book.meta.para];
  if (book.meta.para > 0 && n) n.scrollIntoView(); else scrollTo(0, 0);
}
function savePos() {
  if (view !== "read" || !book || !$("sheet").hidden) return;
  const top = document.querySelector("header").getBoundingClientRect().bottom;
  const n = [...$("paras").children].find(p => p.getBoundingClientRect().bottom > top + 12);
  if (!n) return;
  book.meta.para = Number(n.dataset.i);
  put("meta", book.meta);
}
let posTimer;
addEventListener("scroll", () => { clearTimeout(posTimer); posTimer = setTimeout(savePos, 300); }, { passive: true });
document.addEventListener("visibilitychange", () => { if (document.hidden) savePos(); });
function turnTo(i) { book.meta.chap = i; book.meta.para = 0; put("meta", book.meta); renderChapter(); scrollTo(0, 0); }
$("chap").onchange = () => turnTo(Number($("chap").value));
$("prev").onclick = () => turnTo(book.meta.chap - 1);
$("next").onclick = () => turnTo(book.meta.chap + 1);

function select(s) {
  sel = s;
  [...$("paras").children].forEach((n, i) => n.classList.toggle("on", !!s && i === s.para));
  $("bar").hidden = !(view === "read" && s);
  $("ask").textContent = s && s.text ? "问这句" : "问这段";
}
$("paras").onclick = e => {
  const p = e.target.closest(".para");
  if (!p || !getSelection().isCollapsed) return;
  const i = Number(p.dataset.i);
  select(sel && sel.para === i && !sel.text ? null : { para: i, text: "" });
};
document.addEventListener("selectionchange", () => {
  if (view !== "read" || !$("sheet").hidden) return;
  const s = getSelection();
  if (!s.rangeCount || s.isCollapsed) return;
  const node = s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement;
  const p = node.closest("#paras .para");
  const text = s.toString().trim();
  if (p && text.length > 1) select({ para: Number(p.dataset.i), text: text.slice(0, 600) });
});

/* ---------- 问答 ---------- */
let asked = null, busy = false, lastSpot = "";   // asked = 打开面板时定住的位置
$("ask").onclick = () => {
  if (!sel) return;
  const chap = book.meta.chap, paras = book.chapters[chap].paras;
  asked = { bookId: book.meta.id, book: book.meta.title, author: book.meta.author, chap, chapter: book.chapters[chap].title, para: sel.para, focus: sel.text, passage: paras[sel.para], paras };
  const spot = [asked.bookId, chap, sel.para, sel.text].join("|");
  if (spot !== lastSpot && !busy) $("thread").replaceChildren();
  lastSpot = spot;
  $("quote").textContent = asked.focus || asked.passage;
  book.meta.para = sel.para; put("meta", book.meta);
  getSelection().removeAllRanges();
  history.pushState({ view: "sheet" }, "");
  $("sheet").hidden = false;
};
$("close").onclick = () => history.back();
$("sheet").onclick = e => { if (e.target === $("sheet")) history.back(); };
$("mode").value = store.get("mode") || "chat";
$("mode").onchange = () => store.set("mode", $("mode").value);

function systemPrompt(mode) {
  return "你是陪用户读书的伙伴，像一个认真读过这本书的朋友。可以联系全书、作者的思想和写作背景。"
    + "不确定的事直接说不确定，不要编造书里的内容。不要开场白，不要结尾总结，不要说教，不要金句和对仗句，"
    + "不要用“不是……而是……”的句式。引用用户的话时用原词。用中文，纯文本，不用 Markdown 符号。"
    + (mode === "layer"
      ? "回应方式：分两三层讲清楚，先引用原句，再解释，再联系背景，可以到 500 字。用户问了问题就先直接回答。"
      : "回应方式：像朋友聊书一样说连贯的话，不分点，不用小标题。问事实就简短，问看法或感受可以多说一点。用户问了问题就先直接回答。");
}
function context(a, whole) {
  const around = whole ? a.paras.join("\n").slice(Math.max(0, a.paras.slice(0, a.para).join("\n").length - 6000)).slice(0, 12000)
    : a.paras.slice(Math.max(0, a.para - 3), a.para + 6).join("\n").slice(0, 3500);
  return "书：《" + a.book + "》" + (a.author ? "，" + a.author : "") + "，" + a.chapter + "\n\n"
    + "前后文：\n" + around + "\n\n"
    + "正在读的段落：\n" + a.passage.slice(0, 1500) + "\n\n"
    + (a.focus ? "这次针对这句话：\n" + a.focus + "\n\n" : "");
}
async function stream(messages, onText) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + store.get("key") },
    body: JSON.stringify({ model: MODEL, messages, stream: true, thinking: { type: "disabled" }, max_tokens: 1500 })
  });
  if (!res.ok) throw { status: res.status };
  const reader = res.body.getReader(), dec = new TextDecoder();
  let rest = "", out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    const lines = (rest + dec.decode(value, { stream: true })).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return out;
      try { const c = JSON.parse(data).choices[0].delta.content; if (c) { out += c; onText(out); } } catch (e) {}
    }
  }
}
const why = e => e.status === 401 ? "密钥不对，到设置里检查。" : e.status === 402 ? "DeepSeek 账户余额不足。" : e.status === 429 ? "请求太频繁，稍后再试。"
  : e.status ? "DeepSeek 返回错误 " + e.status + "。" : "网络没连上。";

$("send").onclick = async () => {
  const q = $("note").value.trim();
  if (!q || busy) return;
  if (!store.get("key")) { $("sheet").hidden = true; toast("先填一次 DeepSeek 密钥"); history.replaceState({ view: "set" }, ""); render("set"); return; }
  busy = true; $("send").disabled = true;
  const a = asked;
  const me = el("div", "me", q), ai = el("div", "ai", "…");
  $("thread").append(me, ai); $("note").value = "";
  me.scrollIntoView({ block: "nearest" });
  try {
    const past = (await all("qa")).filter(x => x.bookId === a.bookId && x.a).slice(-3);
    const messages = [{ role: "system", content: systemPrompt($("mode").value) }];
    past.forEach(x => messages.push({ role: "user", content: "（读到" + x.chapter + "时）" + (x.focus ? "针对「" + x.focus.slice(0, 80) + "」" : "") + x.q }, { role: "assistant", content: x.a.slice(0, 600) }));
    messages.push({ role: "user", content: context(a, $("whole").checked) + "我想说：\n" + q });
    const box = $("panelScroll");
    const reply = await stream(messages, t => {
      const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      ai.textContent = t;
      if (stick) box.scrollTop = box.scrollHeight;
    });
    if (!reply) throw { status: "空回复" };
    ai.textContent = reply;
    await put("qa", { bookId: a.bookId, book: a.book, chapter: a.chapter, focus: a.focus, passage: a.passage.slice(0, 1500), q, a: reply, at: Date.now() });
  } catch (e) {
    console.error(e);
    ai.textContent = why(e) + " 你写的话放回输入框了。";
    $("note").value = q;
  }
  busy = false; $("send").disabled = false;
};

/* ---------- 记录 ---------- */
async function renderLog() {
  const list = (await all("qa")).reverse();
  const box = $("vLog"); box.replaceChildren();
  if (!list.length) box.append(el("p", "muted", "还没有问答。"));
  for (const r of list) {
    const d = el("details"), body = el("div", "col");
    const t = new Date(r.at);
    d.append(el("summary", "", (t.getMonth() + 1) + "/" + t.getDate() + " 《" + r.book + "》 " + r.q.slice(0, 30)));
    const rm = el("button", "", "删除这条");
    rm.onclick = async () => { if (confirm("删除这条记录？")) { await del("qa", r.id); renderLog(); } };
    body.append(el("div", "small muted", r.chapter), el("div", "quote", r.focus || r.passage), el("div", "me", r.q), el("div", "ai", r.a), rm);
    d.append(body); box.append(d);
  }
}

/* ---------- 设置 ---------- */
function renderKey() { const k = store.get("key"); $("keyStat").textContent = k ? "已保存，结尾是 " + k.slice(-4) : "还没有密钥。"; $("key").value = ""; }
$("saveKey").onclick = () => { const k = $("key").value.trim(); if (!k) return; store.set("key", k); renderKey(); toast("已保存"); };
$("clearKey").onclick = () => { store.set("key", ""); renderKey(); };

/* ---------- 启动：直接回到上次那本 ---------- */
(async () => {
  try { db = await openDb(); }
  catch (e) { toast("这个浏览器存不了数据，请换 Chrome 或 Edge，并关掉无痕模式"); return; }
  history.replaceState({ view: "shelf" }, "");
  render("shelf");
  const last = store.get("last");
  if (last && await get("meta", last)) openBook(last);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
