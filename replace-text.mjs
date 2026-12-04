#!/usr/bin/env node
/**
 * pdf-replace-text
 *
 * 在 PDF 里把某段文字换成另一段文字：删掉原文字，用相同的基线、字号、字体写入新文字。
 *
 * 交互模式（什么都不带直接运行）：
 *   node replace-text.mjs
 *
 * 命令行模式：
 *   node replace-text.mjs 输入.pdf 输出.pdf --old "旧文字" --new "新文字"
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFStream, PDFRawStream,
  decodePDFRawStream, rgb,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// ---------------------------------------------------------------- ui helpers
const tty = !!stdout.isTTY;
const paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = s => paint('1', s);
const dim = s => paint('2', s);
const cyan = s => paint('36', s);
const green = s => paint('32', s);
const yellow = s => paint('33', s);
const red = s => paint('31', s);

let rl;

function banner() {
  console.log('');
  console.log(`  ${bold(cyan('PDF 文字替换'))}  ${dim('pdf-replace-text')}`);
  console.log(dim('  ────────────────────────────────────────────'));
  console.log(`  ${dim('选一段文字，换成新内容，版式和其它内容不动')}`);
  console.log('');
}

const EOF = () => Object.assign(new Error('输入结束'), { eof: true });

let rlClosed = false;

function askOnce(prompt) {
  return new Promise((resolve, reject) => {
    const onClose = () => { cleanup(); reject(EOF()); };
    const cleanup = () => rl.off('close', onClose);
    rl.question(prompt).then(
      v => { cleanup(); resolve(v); },
      e => { cleanup(); reject(e?.code === 'ERR_USE_AFTER_CLOSE' ? EOF() : e); },
    );
    rl.once('close', onClose);
  });
}

async function ask(question, def = '') {
  if (!rl || rlClosed) throw EOF();
  const hint = def ? dim(` [${def}]`) : '';
  const a = (await askOnce(`  ${cyan('?')} ${question}${hint}: `)).trim();
  return a || def;
}

function printHelp() {
  console.log(`
  PDF 文字替换  pdf-replace-text

  用法:
    node replace-text.mjs                             交互模式（对话向导）
    node replace-text.mjs 输入.pdf 输出.pdf --old "旧文字" --new "新文字" [选项]

    可以重复 --old/--new 做多次替换，按给出的顺序依次执行，最后合成一个文件：
    node replace-text.mjs 输入.pdf 输出.pdf --old "旧1" --new "新1" --old "旧2" --new "新2"

  选项:
    --page N           处理第几页（默认 1）
    --font auto|<路径>  新文字字体，默认 auto = 跟随原文字体
    --font-index N     TTC 字体集合里的序号（默认 0）
    --size N           强制字号（默认沿用原文）
    --color r,g,b      文字颜色，0-1（默认 0,0,0 黑）
    --dry-run          只试跑并报告，不写文件
    -h, --help         显示本帮助

  示例:
    node replace-text.mjs input.pdf output.pdf --old "旧文字" --new "新文字"
    node replace-text.mjs input.pdf output.pdf --old "旧标题" --new "新标题" --old "旧备注" --new "新备注"
`);
}

async function askYesNo(question, def = true) {
  const a = (await ask(`${question} ${dim(def ? '(Y/n)' : '(y/N)')}`, '')).toLowerCase();
  if (!a) return def;
  return a === 'y' || a === 'yes' || a === '是';
}

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const a = { page: 1, font: 'auto', fontIndex: 0, size: null, color: [0, 0, 0], dry: false, pairs: [] };
  const rest = [];
  let old = null;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--old') old = argv[++i];
    else if (t === '--new') {
      const val = argv[++i];
      if (old === null || old === undefined) { a.missingOld = true; continue; }
      a.pairs.push({ old, new: val });
      old = null;
    }
    else if (t === '--page') a.page = Number(argv[++i]);
    else if (t === '--font') a.font = argv[++i];
    else if (t === '--font-index') a.fontIndex = Number(argv[++i]);
    else if (t === '--size') a.size = Number(argv[++i]);
    else if (t === '--color') a.color = argv[++i].split(',').map(Number);
    else if (t === '--dry-run') a.dry = true;
    else rest.push(t);
  }
  if (old !== null && old !== undefined) a.pendingOld = old;
  a.input = rest[0];
  a.output = rest[1];
  return a;
}

// ---------------------------------------------------------------- local fonts
const LOCAL_FONTS = {
  simsun: { file: 'C:\\Windows\\Fonts\\simsun.ttc', index: 0 },
  nsimsun: { file: 'C:\\Windows\\Fonts\\simsun.ttc', index: 1 },
  simhei: { file: 'C:\\Windows\\Fonts\\simhei.ttf' },
  simkai: { file: 'C:\\Windows\\Fonts\\simkai.ttf' },
  simfang: { file: 'C:\\Windows\\Fonts\\simfang.ttf' },
  stkaiti: { file: 'C:\\Windows\\Fonts\\STKAITI.TTF' },
  stsong: { file: 'C:\\Windows\\Fonts\\STSONG.TTF' },
  deng: { file: 'C:\\Windows\\Fonts\\Deng.ttf' },
  msyh: { file: 'C:\\Windows\\Fonts\\msyh.ttc', index: 0 },
  courier: { file: 'C:\\Windows\\Fonts\\cour.ttf' },
  courierBold: { file: 'C:\\Windows\\Fonts\\courbd.ttf' },
  arial: { file: 'C:\\Windows\\Fonts\\arial.ttf' },
  arialBold: { file: 'C:\\Windows\\Fonts\\arialbd.ttf' },
  times: { file: 'C:\\Windows\\Fonts\\times.ttf' },
  timesBold: { file: 'C:\\Windows\\Fonts\\timesbd.ttf' },
};

function pdfNameToText(name) {
  const bytes = name.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const buf = Buffer.from(bytes, 'latin1');
  const utf8 = buf.toString('utf8');
  return utf8.includes('\uFFFD') ? bytes : utf8;
}

function pickLocalFont(base, isBold) {
  const n = pdfNameToText(base).replace(/^[A-Z]{6}\+/, '');
  if (/Courier/i.test(n)) return { ...(isBold ? LOCAL_FONTS.courierBold : LOCAL_FONTS.courier), name: isBold ? 'Courier New Bold' : 'Courier New' };
  if (/NSimSun|新宋体/.test(n)) return { ...LOCAL_FONTS.nsimsun, name: '新宋体 NSimSun' };
  if (/STSong|华文宋体/.test(n)) return { ...LOCAL_FONTS.stsong, name: '华文宋体 STSong' };
  if (/SimSun|宋体/.test(n)) return { ...LOCAL_FONTS.simsun, name: '宋体 SimSun' };
  if (/SimHei|黑体/.test(n)) return { ...LOCAL_FONTS.simhei, name: '黑体 SimHei' };
  if (/STKaiti|华文楷体/.test(n)) return { ...LOCAL_FONTS.stkaiti, name: '华文楷体 STKaiti' };
  if (/KaiTi|楷体/.test(n)) return { ...LOCAL_FONTS.simkai, name: '楷体 KaiTi' };
  if (/FangSong|仿宋/.test(n)) return { ...LOCAL_FONTS.simfang, name: '仿宋 FangSong' };
  if (/DengXian|等线/.test(n)) return { ...LOCAL_FONTS.deng, name: '等线 DengXian' };
  if (/Microsoft.?YaHei|微软雅黑/.test(n)) return { ...LOCAL_FONTS.msyh, name: '微软雅黑' };
  if (/Arial/i.test(n)) return { ...(isBold ? LOCAL_FONTS.arialBold : LOCAL_FONTS.arial), name: isBold ? 'Arial Bold' : 'Arial' };
  if (/Times/i.test(n)) return { ...(isBold ? LOCAL_FONTS.timesBold : LOCAL_FONTS.times), name: isBold ? 'Times New Roman Bold' : 'Times New Roman' };
  return null;
}

// ---------------------------------------------------------------- TTC -> TTF
function ttcChecksum(b) {
  const p = Buffer.alloc((b.length + 3) & ~3);
  b.copy(p);
  let sum = 0;
  for (let i = 0; i < p.length; i += 4) sum = (sum + p.readUInt32BE(i)) >>> 0;
  return sum;
}

function extractFromTtc(buf, index) {
  if (buf.readUInt32BE(0) !== 0x74746366) return buf;
  const numFonts = buf.readUInt32BE(8);
  if (index >= numFonts) throw new Error(`TTC 里只有 ${numFonts} 个字体`);
  const base = buf.readUInt32BE(12 + index * 4);
  const numTables = buf.readUInt16BE(base + 4);
  const recs = [];
  for (let i = 0; i < numTables; i++) {
    const o = base + 12 + i * 16;
    recs.push({
      tag: buf.toString('latin1', o, o + 4),
      offset: buf.readUInt32BE(o + 8),
      length: buf.readUInt32BE(o + 12),
    });
  }
  let searchRange = 1, entrySelector = 0;
  while (searchRange * 2 <= numTables) { searchRange *= 2; entrySelector++; }
  searchRange *= 16;
  const headerLen = 12 + numTables * 16;
  const total = headerLen + recs.reduce((s, r) => s + ((r.length + 3) & ~3), 0);
  const out = Buffer.alloc(total);
  out.writeUInt32BE(buf.readUInt32BE(base), 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(searchRange, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(numTables * 16 - searchRange, 10);
  let p = headerLen;
  const groups = [];
  recs.forEach((r, i) => {
    const data = Buffer.from(buf.subarray(r.offset, r.offset + r.length));
    out.write(r.tag, 12 + i * 16, 4, 'latin1');
    out.writeUInt32BE(ttcChecksum(data), 12 + i * 16 + 4);
    out.writeUInt32BE(p, 12 + i * 16 + 8);
    out.writeUInt32BE(r.length, 12 + i * 16 + 12);
    data.copy(out, p);
    groups.push({ tag: r.tag, pos: p });
    p += (r.length + 3) & ~3;
  });
  const head = groups.find(g => g.tag === 'head');
  if (head) {
    out.writeUInt32BE(0, head.pos + 8);
    out.writeUInt32BE((0xB1B0AFBA - ttcChecksum(out)) >>> 0, head.pos + 8);
  }
  return out;
}

// ---------------------------------------------------------------- pdf bits
let ctx;

function streamBytes(st) {
  return Buffer.from(decodePDFRawStream(st).decode());
}

function cleanDict(dict) {
  const d = dict.clone();
  for (const k of ['Filter', 'DecodeParms', 'Length']) d.delete(PDFName.of(k));
  return d;
}

function decodeLiteral(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x5c) {
      const n = raw.charCodeAt(++i);
      if (n === 0x6e) out.push(10);
      else if (n === 0x72) out.push(13);
      else if (n === 0x74) out.push(9);
      else if (n === 0x62) out.push(8);
      else if (n === 0x66) out.push(12);
      else if (n >= 0x30 && n <= 0x37) {
        let oct = raw[i];
        for (let k = 0; k < 2 && raw[i + 1] >= '0' && raw[i + 1] <= '7'; k++) oct += raw[++i];
        out.push(parseInt(oct, 8) & 0xff);
      } else out.push(n);
    } else out.push(c);
  }
  return Buffer.from(out);
}

function buildFontTable(resources) {
  const table = new Map();
  const dict = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!dict) return table;
  for (const [key, ref] of dict.entries()) {
    const name = key.asString().replace(/^\//, '');
    const f = ctx.lookup(ref);
    if (!f) continue;
    const subtype = f.get(PDFName.of('Subtype'))?.toString() ?? '';
    let codeLen = subtype === '/Type0' ? 2 : 1;
    const base = f.get(PDFName.of('BaseFont'))?.toString() ?? name;

    let isBold = /bold/i.test(pdfNameToText(base));
    if (subtype === '/Type0') {
      const d = f.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
      const cid = d && d.size() ? ctx.lookup(d.get(0)) : null;
      const desc = cid?.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      if (desc) {
        const w = desc.get(PDFName.of('FontWeight'));
        const flags = desc.get(PDFName.of('Flags'));
        if (w && Number(w.toString()) >= 600) isBold = true;
        if (flags && (Number(flags.toString()) & 0x40000)) isBold = true;
      }
    } else {
      const desc = f.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      const w = desc?.get(PDFName.of('FontWeight'));
      if (w && Number(w.toString()) >= 600) isBold = true;
    }

    const map = new Map();
    const tu = f.lookupMaybe(PDFName.of('ToUnicode'), PDFStream);
    if (tu) {
      const t = streamBytes(tu).toString('latin1');
      for (const blk of t.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
        const first = blk[1].match(/<([0-9A-Fa-f]+)>/);
        if (first) codeLen = Math.max(1, first[1].length / 2);
      }
      for (const blk of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
        for (const p of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g))
          map.set(parseInt(p[1], 16), String.fromCharCode(parseInt(p[2], 16)));
      for (const blk of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
        for (const r of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
          const a = parseInt(r[1], 16), b = parseInt(r[2], 16), c = parseInt(r[3], 16);
          for (let i = a; i <= b; i++) map.set(i, String.fromCharCode(c + (i - a)));
        }
    }
    table.set(name, { map, codeLen, type0: subtype === '/Type0', base, bold: isBold });
  }
  return table;
}

function decodeBytes(bytes, font) {
  if (!font) return null;
  if (font.type0) {
    if (font.codeLen !== 2) return null;
    let s = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const ch = font.map.get((bytes[i] << 8) | bytes[i + 1]);
      if (ch === undefined) return s || null;
      s += ch;
    }
    return s;
  }
  let s = '';
  for (const b of bytes) s += font.map.get(b) ?? String.fromCharCode(b);
  return s;
}

function decodeShowToken(tok, font) {
  if (tok.startsWith('<')) {
    const hex = tok.slice(1, -1).replace(/\s+/g, '');
    return decodeBytes(Buffer.from(hex, 'hex'), font);
  }
  return decodeBytes(decodeLiteral(tok.slice(1, -1)), font);
}

const TOKEN_RE = /\/([A-Za-z0-9_.#-]+)\s+[-\d.]+\s+Tf|(\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>)\s*Tj|\[([^\]]*)\]\s*TJ/g;
const ARR_RE = /(\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>)/g;

function blankInContent(content, fonts, target) {
  const edits = [];
  const used = [];
  let font = null;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(content))) {
    if (m[1]) { font = m[1]; continue; }
    let text = null;
    if (m[2] !== undefined) {
      text = decodeShowToken(m[2], fonts.get(font));
    } else if (m[3] !== undefined) {
      let s = '';
      let mm;
      ARR_RE.lastIndex = 0;
      while ((mm = ARR_RE.exec(m[3]))) s += decodeShowToken(mm[1], fonts.get(font)) ?? '';
      text = s;
    }
    if (text !== null && text.trim() === target) {
      edits.push({ start: m.index, end: m.index + m[0].length, kind: m[2] !== undefined ? 'Tj' : 'TJ' });
      const fe = fonts.get(font);
      if (fe) used.push(fe);
    }
  }
  if (!edits.length) return { content, count: 0, used };
  let out = content;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + (e.kind === 'Tj' ? '()Tj' : '[]TJ') + out.slice(e.end);
  }
  return { content: out, count: edits.length, used };
}

function collectStreams(page) {
  const pageFonts = buildFontTable(page.node.Resources());
  const streams = [];
  const seen = new Set();

  const contents = page.node.Contents();
  const mainRefs = contents instanceof PDFArray ? contents.asArray() : [page.node.get(PDFName.of('Contents'))];
  const main = mainRefs.map(ref => ({
    ref, fonts: pageFonts, content: streamBytes(ctx.lookup(ref)).toString('latin1'), isMain: true,
  }));

  const xo = page.node.Resources().lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (xo) {
    for (const [, ref] of xo.entries()) {
      const key = ref.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const st = ctx.lookup(ref);
      if (!st || st.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') continue;
      const resources = st.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
      const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict) ? buildFontTable(resources) : pageFonts;
      streams.push({ ref, fonts, content: streamBytes(st).toString('latin1'), isMain: false });
    }
  }
  return { main, forms: streams, pageFonts };
}

// ---------------------------------------------------------------- session
// 一次会话对应一个 PDF：所有替换都在内存里连续做，最后一次性写出。
async function openSession(input, pageNum) {
  const bytes = fs.readFileSync(input);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  ctx = doc.context;
  const page = doc.getPage(pageNum - 1);
  const s = { input, pageNum, doc, page, edits: [], mainWrapped: false, bytes };
  await refreshSession(s);
  return s;
}

// 保存到内存并重新加载，让文字列表和内容流都反映刚才的修改
async function refreshSession(s) {
  s.bytes = await s.doc.save();
  const doc = await PDFDocument.load(s.bytes, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  ctx = doc.context;
  s.doc = doc;
  s.page = doc.getPage(s.pageNum - 1);

  const pdfjsDoc = await getDocument({ data: new Uint8Array(s.bytes), useSystemFonts: true }).promise;
  s.pdfjsDoc = pdfjsDoc;
  s.textContent = await (await pdfjsDoc.getPage(s.pageNum)).getTextContent();
  const c = collectStreams(s.page);
  s.main = c.main;
  s.forms = c.forms;
  return s;
}

function collectHits(textContent, target) {
  return textContent.items
    .filter(it => it.str && it.str.trim() === target)
    .map(it => {
      const [, , c, d, e, f] = it.transform;
      return { x: e, y: f, size: Math.hypot(c, d), width: it.width };
    });
}

const fontByteCache = new Map();
function loadFontBytes(spec) {
  const key = `${spec.file}#${spec.index ?? 0}`;
  if (!fontByteCache.has(key)) {
    fontByteCache.set(key, extractFromTtc(fs.readFileSync(spec.file), spec.index ?? 0));
  }
  return fontByteCache.get(key);
}

function measure(fontSpec, text, size) {
  try {
    const fk = fontkit.create(loadFontBytes(fontSpec));
    return (fk.layout(text).advanceWidth / fk.unitsPerEm) * size;
  } catch {
    return null;
  }
}

async function applyEdit(s, opts) {
  const target = (opts.old || '').trim();
  const newText = opts.new;
  const hits = collectHits(s.textContent, target);
  if (!hits.length) {
    const err = new Error(`第 ${s.pageNum} 页没有完全等于「${target}」的文字段`);
    err.code = 2;
    throw err;
  }

  let blanked = 0;
  const usedFonts = [];
  const writes = new Map();
  for (const st of [...s.main, ...s.forms]) {
    const r = blankInContent(st.content, st.fonts, target);
    if (r.count) {
      blanked += r.count;
      usedFonts.push(...r.used);
      writes.set(st.ref.toString(), { ref: st.ref, content: r.content });
    }
  }
  if (!blanked) {
    const err = new Error('内容流里定位不到对应文字（可能被拆成多段或编码特殊）');
    err.code = 3;
    throw err;
  }

  // 第一次编辑时给整页内容包一层 q/Q，隔离页面自带的全局 cm
  if (!s.mainWrapped) {
    s.main.forEach((m, idx) => {
      const w = writes.get(m.ref.toString());
      let content = w ? w.content : m.content;
      if (idx === 0) content = 'q\n' + content;
      if (idx === s.main.length - 1) content = content + '\nQ\n';
      writes.set(m.ref.toString(), { ref: m.ref, content });
    });
    s.mainWrapped = true;
  }

  for (const { ref, content } of writes.values()) {
    const st = ctx.lookup(ref);
    ctx.assign(ref, PDFRawStream.of(cleanDict(st.dict), Buffer.from(content, 'latin1')));
  }

  let fontSpec;
  if (opts.font && opts.font !== 'auto') {
    fontSpec = { file: opts.font, index: opts.fontIndex ?? 0, name: path.basename(opts.font) };
  } else {
    const src = usedFonts[0];
    fontSpec = src ? pickLocalFont(src.base, src.bold) : null;
    if (!fontSpec) fontSpec = { ...LOCAL_FONTS.simsun, name: '宋体 SimSun' };
  }

  const font = await s.doc.embedFont(loadFontBytes(fontSpec), { subset: true });
  const color = rgb(...(opts.color || [0, 0, 0]));
  const n = Math.min(blanked, hits.length);
  for (const h of hits.slice(0, n)) {
    s.page.drawText(newText, { x: h.x, y: h.y, size: opts.size ?? h.size, font, color });
  }

  const info = {
    old: target,
    new: newText,
    page: s.pageNum,
    count: n,
    size: opts.size ?? hits[0].size,
    srcFont: usedFonts[0] ? pdfNameToText(usedFonts[0].base).replace(/^[A-Z]{6}\+/, '').replace(/^\//, '') : '未知',
    fontName: fontSpec.name,
    fallback: (!opts.font || opts.font === 'auto') && usedFonts[0] && !pickLocalFont(usedFonts[0].base, usedFonts[0].bold),
  };
  s.edits.push(info);

  await refreshSession(s);
  return info;
}

async function saveSession(s, output) {
  fs.writeFileSync(output, await s.doc.save());
  return s.edits;
}

async function replacePairs(opts) {
  const s = await openSession(opts.input, opts.page);
  const results = [];
  for (const pair of opts.pairs) {
    results.push(await applyEdit(s, {
      old: pair.old,
      new: pair.new,
      font: opts.font,
      fontIndex: opts.fontIndex,
      size: opts.size,
      color: opts.color,
    }));
  }
  if (!opts.dry) await saveSession(s, opts.output);
  return results;
}

// ---------------------------------------------------------------- wizard
function truncate(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

async function wizard() {
  banner();

  let again = true;
  while (again) {
    // 1. 输入文件
    let input;
    while (true) {
      const raw = await ask('输入 PDF 路径（可直接把文件拖进来）');
      const p = raw.replace(/^["']|["']$/g, '').trim();
      if (!p) { console.log(`  ${red('✖')} 请输入路径`); continue; }
      if (!fs.existsSync(p)) { console.log(`  ${red('✖')} 找不到：${p}`); continue; }
      if (!/\.pdf$/i.test(p)) { console.log(`  ${red('✖')} 不是 PDF 文件`); continue; }
      input = path.resolve(p);
      break;
    }

    const doc0 = await getDocument({ data: new Uint8Array(fs.readFileSync(input)), useSystemFonts: true }).promise;
    const pages = doc0.numPages;
    console.log(`  ${green('✔')} ${path.basename(input)}  ${dim(`${pages} 页`)}`);

    // 2. 页码
    let page = 1;
    if (pages > 1) {
      while (true) {
        const a = await ask(`处理第几页（1-${pages}）`, '1');
        const n = Number(a);
        if (!Number.isInteger(n) || n < 1 || n > pages) { console.log(`  ${red('✖')} 页码无效`); continue; }
        page = n;
        break;
      }
    }

    const S = await openSession(input, page);
    if (!S.textContent.items.some(i => i.str && i.str.trim())) {
      console.log(`  ${yellow('!')} 这一页没有文字（可能是扫描件）`);
      again = await askYesNo('换一个文件继续？');
      continue;
    }

    // 3. 逐次替换，全部在内存里完成，最后一次性写出
    while (true) {
      const items = S.textContent.items.filter(i => i.str && i.str.trim());
      console.log('');
      const tag = S.edits.length ? dim(` · 已替换 ${S.edits.length} 处`) : '';
      console.log(`  ${bold('第 ' + page + ' 页的文字段')}  ${dim(`共 ${items.length} 段`)}${tag}`);
      const shown = items.slice(0, 120);
      shown.forEach((it, i) => {
        const [, , c, d, e, f] = it.transform;
        const size = Math.hypot(c, d).toFixed(1);
        console.log(
          `  ${dim(String(i + 1).padStart(3))}) ${truncate(it.str.trim(), 36).padEnd(38)} ${dim(`${size}pt  (${e.toFixed(0)}, ${f.toFixed(0)})`)}`
        );
      });
      if (items.length > shown.length) console.log(dim(`  … 其余 ${items.length - shown.length} 段未显示`));

      let target = null;
      while (!target) {
        const a = await ask('选择序号，或直接输入要替换的文字（0 = 手动输入）');
        if (!a) continue;
        if (/^\d+$/.test(a)) {
          const n = Number(a);
          if (n === 0) {
            const manual = await ask('要替换的文字');
            if (manual) target = manual;
            continue;
          }
          if (n < 1 || n > shown.length) { console.log(`  ${red('✖')} 序号超出范围`); continue; }
          target = shown[n - 1].str.trim();
        } else {
          target = a;
        }
      }

      // 4. 新内容
      let newText = '';
      while (!newText) {
        newText = await ask(`把「${truncate(target, 20)}」替换成什么`);
        if (!newText) console.log(`  ${red('✖')} 不能为空`);
      }

      // 5. 预览
      const hits = collectHits(S.textContent, target);
      const scan = (() => {
        const used = [];
        for (const st of [...S.main, ...S.forms]) {
          const r = blankInContent(st.content, st.fonts, target);
          used.push(...r.used);
        }
        return used[0] || null;
      })();

      let srcName = '未知';
      let sameFont = { ...LOCAL_FONTS.simsun, name: '宋体 SimSun' };
      if (scan) {
        srcName = pdfNameToText(scan.base).replace(/^[A-Z]{6}\+/, '').replace(/^\//, '');
        sameFont = pickLocalFont(scan.base, scan.bold) || sameFont;
      }

      const size = hits[0] ? hits[0].size : 9;
      const oldW = hits[0]?.width ?? null;
      const newW = measure(sameFont, newText, size);

      console.log('');
      console.log(`  ${bold('预览')}`);
      console.log(`    原文  ${target}`);
      console.log(`    ${dim('字体')}  ${srcName}  ${size.toFixed(1)}pt${oldW ? dim(`  宽 ${oldW.toFixed(1)}pt`) : ''}`);
      console.log(`    新文  ${green(newText)}`);
      if (newW) console.log(`    ${dim('预计')}  ${sameFont.name}  ${size.toFixed(1)}pt  宽 ${newW.toFixed(1)}pt`);
      console.log(`    ${dim('命中')}  第 ${page} 页 ${hits.length} 处`);
      if (oldW && newW && newW > oldW * 1.02) {
        console.log(`  ${yellow('!')} 新文字比原文宽 ${(newW - oldW).toFixed(1)}pt，可能压到右边内容`);
      }

      if (!(await askYesNo('确认替换？'))) {
        console.log(`  ${dim('已取消')}`);
      } else {
        try {
          const info = await applyEdit(S, { old: target, new: newText, font: 'auto', color: [0, 0, 0] });
          console.log(`  ${green('✔')} 第 ${S.edits.length} 处：${truncate(target, 16)} -> ${truncate(info.new, 16)}  ${dim(`${info.count} 处 ${info.size.toFixed(1)}pt ${info.fontName}`)}`);
          if (info.fallback) console.log(`    ${yellow('!')} 原字体没有匹配到本地字体，已回退宋体；可用 --font 指定`);
        } catch (e) {
          console.log(`  ${red('✖')} ${e.message}`);
        }
      }

      if (!(await askYesNo('继续替换这个文件里的其它文字？', false))) break;
    }

    // 6. 一次性写出
    if (!S.edits.length) {
      console.log('');
      console.log(`  ${dim('这个文件没有做任何修改，未输出')}`);
    } else {
      const base = path.basename(input, path.extname(input));
      const defOut = path.join(path.dirname(input), `${base}_已替换.pdf`);
      let out;
      while (true) {
        const a = await ask('输出文件', defOut);
        out = path.resolve(a.replace(/^["']|["']$/g, '').trim());
        if (out.toLowerCase() === input.toLowerCase()) {
          console.log(`  ${red('✖')} 输出不能覆盖输入文件，换一个名字`);
          continue;
        }
        break;
      }

      await saveSession(S, out);
      console.log('');
      console.log(`  ${green('✔')} 完成：${bold(path.basename(out))}  ${dim(`共 ${S.edits.reduce((n, e) => n + e.count, 0)} 处，${S.edits.length} 组替换`)}`);
      S.edits.forEach((r, i) => {
        console.log(`    ${dim(`[${i + 1}]`)} ${truncate(r.old, 18)} -> ${green(truncate(r.new, 18))}  ${dim(`${r.count} 处 ${r.size.toFixed(1)}pt ${r.srcFont} -> ${r.fontName}`)}`);
      });
    }

    again = await askYesNo('继续处理另一个文件？', false);
    if (again) console.log('');
  }

  console.log('');
  console.log(`  ${dim('拜拜 👋')}`);
  console.log('');
}

// ---------------------------------------------------------------- main
async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    printHelp();
    return;
  }
  const args = parseArgs(argv);

  if (!args.input && !args.pairs.length) {
    rl = readline.createInterface({ input: stdin, output: stdout });
    rl.on('close', () => { rlClosed = true; });
    rl.on('SIGINT', () => { console.log('\n  已取消.'); process.exit(0); });
    try {
      await wizard();
    } finally {
      rl.close();
    }
    return;
  }

  if (!args.input || !args.output || !args.pairs.length || args.pendingOld || args.missingOld) {
    console.error('用法:');
    console.error('  node replace-text.mjs                      # 交互模式');
    console.error('  node replace-text.mjs 输入.pdf 输出.pdf --old "旧文字" --new "新文字"');
    console.error('  node replace-text.mjs 输入.pdf 输出.pdf --old "旧1" --new "新1" --old "旧2" --new "新2"');
    process.exitCode = 1;
    return;
  }

  const results = await replacePairs({
    input: path.resolve(args.input),
    output: path.resolve(args.output),
    pairs: args.pairs,
    page: args.page,
    font: args.font,
    fontIndex: args.fontIndex,
    size: args.size,
    color: args.color,
    dry: args.dry,
  });

  if (args.dry) {
    console.log(JSON.stringify({ page: args.page, edits: results }, null, 2));
    return;
  }

  const total = results.reduce((n, r) => n + r.count, 0);
  results.forEach((r, i) => {
    console.log(`[${i + 1}] ${r.old} -> ${r.new}  ${r.count} 处 ${r.size.toFixed(1)}pt  ${r.srcFont} -> ${r.fontName}`);
  });
  console.log(`完成：${path.basename(args.output)}  共 ${total} 处，${results.length} 组替换`);
}

main().catch(e => {
  if (e && e.eof) {
    console.log('');
    console.log(dim('  输入已结束，退出。'));
    process.exitCode = 0;
    return;
  }
  console.error(e.code === 2 || e.code === 3 ? `错误：${e.message}` : e);
  process.exitCode = typeof e.code === 'number' ? e.code : 1;
});
