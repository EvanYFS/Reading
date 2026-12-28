// 在手机上解析 epub / txt，不依赖任何外部库。
"use strict";

async function unzip(file) {
  const buf = await file.arrayBuffer();
  const v = new DataView(buf), u8 = new Uint8Array(buf);
  let end = -1;
  for (let i = buf.byteLength - 22; i >= 0 && i >= buf.byteLength - 65557; i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("bad");
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const files = {}, dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const n = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    files[dec.decode(u8.subarray(p + 46, p + 46 + n))] = { method, size, local };
    p += 46 + n + extra + comment;
  }
  return async name => {
    const f = files[name];
    if (!f) return null;
    const start = f.local + 30 + v.getUint16(f.local + 26, true) + v.getUint16(f.local + 28, true);
    const data = u8.subarray(start, start + f.size);
    if (f.method === 0) return dec.decode(data);
    if (!window.DecompressionStream) throw new Error("old");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).text();
  };
}

const splitLines = t => t.split(/\n+/).map(s => s.trim()).filter(Boolean);

async function readEpub(file) {
  const read = await unzip(file);
  const xml = s => new DOMParser().parseFromString(s, "application/xml");
  const tags = (d, n) => [...d.getElementsByTagNameNS("*", n)];
  const container = await read("META-INF/container.xml");
  if (!container) throw new Error("bad");
  const root = tags(xml(container), "rootfile")[0].getAttribute("full-path");
  const opf = xml(await read(root));
  const base = root.slice(0, root.lastIndexOf("/") + 1);
  const manifest = {};
  tags(opf, "item").forEach(i => { manifest[i.getAttribute("id")] = { href: i.getAttribute("href"), type: i.getAttribute("media-type") || "" }; });
  const chapters = [];
  const blocks = "p,h1,h2,h3,h4,li,blockquote,div";
  for (const ref of tags(opf, "itemref")) {
    const item = manifest[ref.getAttribute("idref")];
    if (!item || !/html/.test(item.type)) continue;
    const path = decodeURIComponent(new URL(item.href, "http://x/" + base).pathname.slice(1));
    const html = await read(path);
    if (!html) continue;
    const doc = new DOMParser().parseFromString(html, "text/html");
    let paras = [...doc.body.querySelectorAll(blocks)]
      .filter(n => !n.querySelector(blocks))
      .map(n => n.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
    const whole = (doc.body.textContent || "").trim();
    // 有些书的正文直接写在外层标签里，上面的方法会漏掉大半，这时按行切。
    if (paras.join("").length < whole.replace(/\s+/g, " ").length * 0.6) paras = splitLines(whole);
    if (paras.join("").length < 40) continue;
    const h = doc.querySelector("h1,h2,h3");
    chapters.push({ title: (h && h.textContent.trim().slice(0, 40)) || paras[0].slice(0, 24), paras });
  }
  const t = tags(opf, "title")[0], a = tags(opf, "creator")[0];
  return { title: (t && t.textContent.trim()) || file.name.replace(/\.epub$/i, ""), author: a ? a.textContent.trim() : "", chapters };
}

async function readTxt(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch (e) { text = new TextDecoder("gbk").decode(buf); }
  const title = file.name.replace(/\.txt$/i, "");
  const re = /^(第[零一二三四五六七八九十百千两0-9]+[章节回篇卷]|chapter\s+\d+)/i;
  const lines = splitLines(text);
  let chapters = [], cur = null;
  for (const l of lines) {
    const isHead = re.test(l) && l.length < 50;
    if (isHead || !cur) { cur = { title: isHead ? l.slice(0, 40) : "开头", paras: [] }; chapters.push(cur); }
    cur.paras.push(l);
  }
  // 没有章节标题，或者某一章太长（手机上会卡），就按字数分段。
  const out = [];
  for (const c of chapters) {
    let part = [], n = 0, k = 1;
    const name = () => chapters.length < 2 ? "第 " + (out.length + 1) + " 部分" : c.title + (k > 1 ? "（" + k + "）" : "");
    for (const p of c.paras) {
      part.push(p); n += p.length;
      if (n > 6000) { out.push({ title: name(), paras: part }); part = []; n = 0; k++; }
    }
    if (part.length) out.push({ title: name(), paras: part });
  }
  return { title, author: "", chapters: out };
}

const parseBook = file => /\.epub$/i.test(file.name) || file.type === "application/epub+zip" ? readEpub(file) : readTxt(file);
