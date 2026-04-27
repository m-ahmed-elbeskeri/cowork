// JSZip façade with byte-stable passthrough semantics for .docx files.
//
// Identical contract to server/lib/pptx/zip-fs.js:
// 1. loadFromBuffer() reads a .docx and snapshots every part's original bytes.
// 2. Untouched parts pass through verbatim — toBuffer() emits original bytes.
// 3. setXmlDom / setXmlString / setBinary mark a part as "touched"; touched
//    parts are re-serialised on toBuffer(). XML parts go through the custom
//    serialiser shared with the pptx pipeline.
// 4. removePart / addPart for the rare cases (we don't add parts in v1).
//
// Why duplicate (not import) the pptx version? .docx and .pptx are two
// independent OOXML editors; coupling them through a shared module would
// turn a docx-only refactor into a cross-format risk. The bytes saved are
// negligible.

import JSZip from 'jszip';
import { parseXml, serializeXml } from './xml-utils.js';

export class ZipFs {
  constructor() {
    this.zip = null;
    this.original = new Map();
    this.touched = new Map();
    this.removed = new Set();
    this.parsedDoms = new Map();
  }

  static async loadFromBuffer(buffer) {
    const fs = new ZipFs();
    fs.zip = await JSZip.loadAsync(buffer);
    const names = Object.keys(fs.zip.files);
    for (const name of names) {
      const f = fs.zip.files[name];
      if (f.dir) continue;
      const bytes = await f.async('nodebuffer');
      fs.original.set(name, bytes);
    }
    return fs;
  }

  static empty() {
    const fs = new ZipFs();
    fs.zip = new JSZip();
    return fs;
  }

  hasPart(part) {
    if (this.removed.has(part)) return false;
    if (this.touched.has(part)) return true;
    return this.original.has(part);
  }

  listParts(prefix) {
    const out = new Set();
    for (const name of this.original.keys()) {
      if (this.removed.has(name)) continue;
      if (prefix && !name.startsWith(prefix)) continue;
      out.add(name);
    }
    for (const name of this.touched.keys()) {
      if (this.removed.has(name)) continue;
      if (prefix && !name.startsWith(prefix)) continue;
      out.add(name);
    }
    return Array.from(out).sort();
  }

  getXmlString(part) {
    if (this.removed.has(part)) {
      throw new Error(`Part removed: ${part}`);
    }
    if (this.touched.has(part)) {
      const t = this.touched.get(part);
      if (t.kind === 'dom') return serializeXml(t.dom);
      if (t.kind === 'xml') return t.text;
      if (t.kind === 'binary') return t.buffer.toString('utf8');
    }
    const buf = this.original.get(part);
    if (!buf) throw new Error(`Part not found: ${part}`);
    return stripBom(buf.toString('utf8'));
  }

  getXmlDom(part) {
    if (this.parsedDoms.has(part)) return this.parsedDoms.get(part);
    const text = this.getXmlString(part);
    const dom = parseXml(text);
    this.parsedDoms.set(part, dom);
    return dom;
  }

  setXmlDom(part, dom) {
    this.touched.set(part, { kind: 'dom', dom });
    this.parsedDoms.set(part, dom);
    this.removed.delete(part);
  }

  setXmlString(part, text) {
    this.touched.set(part, { kind: 'xml', text });
    this.parsedDoms.delete(part);
    this.removed.delete(part);
  }

  getBinary(part) {
    if (this.removed.has(part)) throw new Error(`Part removed: ${part}`);
    if (this.touched.has(part)) {
      const t = this.touched.get(part);
      if (t.kind === 'binary') return t.buffer;
      if (t.kind === 'dom') return Buffer.from(serializeXml(t.dom), 'utf8');
      if (t.kind === 'xml') return Buffer.from(t.text, 'utf8');
    }
    const buf = this.original.get(part);
    if (!buf) throw new Error(`Part not found: ${part}`);
    return buf;
  }

  setBinary(part, buffer) {
    if (!Buffer.isBuffer(buffer)) {
      throw new TypeError(`setBinary: expected Buffer for ${part}`);
    }
    this.touched.set(part, { kind: 'binary', buffer });
    this.parsedDoms.delete(part);
    this.removed.delete(part);
  }

  removePart(part) {
    this.removed.add(part);
    this.touched.delete(part);
    this.parsedDoms.delete(part);
  }

  isTouched(part) {
    return this.touched.has(part);
  }

  async toBuffer() {
    const out = new JSZip();
    for (const [name, buf] of this.original) {
      if (this.removed.has(name)) continue;
      if (this.touched.has(name)) {
        const t = this.touched.get(name);
        if (t.kind === 'dom') out.file(name, serializeXml(t.dom));
        else if (t.kind === 'xml') out.file(name, t.text);
        else if (t.kind === 'binary') out.file(name, t.buffer);
      } else {
        out.file(name, buf);
      }
    }
    for (const [name, t] of this.touched) {
      if (this.original.has(name)) continue;
      if (this.removed.has(name)) continue;
      if (t.kind === 'dom') out.file(name, serializeXml(t.dom));
      else if (t.kind === 'xml') out.file(name, t.text);
      else if (t.kind === 'binary') out.file(name, t.buffer);
    }
    return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
}

function stripBom(s) {
  if (s.charCodeAt(0) === 0xfeff) return s.slice(1);
  return s;
}
