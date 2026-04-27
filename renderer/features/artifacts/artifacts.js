// Pure detection + preview-HTML generation for code fences in assistant
// messages. No DOM access — the panel UI lives in ./panel.js and calls
// `buildPreviewHtml` from here.

const KIND_MAP = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  mermaid: 'mermaid',
  chart: 'mermaid',
  flowchart: 'mermaid',
  diagram: 'mermaid',
  sequence: 'mermaid',
  gantt: 'mermaid',
  er: 'mermaid',
  erdiagram: 'mermaid',
  jsx: 'react',
  tsx: 'react',
  react: 'react',
  javascript: 'javascript',
  js: 'javascript',
  python: 'python',
  py: 'python',
  csv: 'csv'
};

export const SUPPORTED_KINDS = new Set(['html', 'svg', 'mermaid', 'react', 'javascript', 'python', 'csv']);
export { KIND_MAP };

export function parseCodeFences(text) {
  if (!text || typeof text !== 'string') return [];
  const blocks = [];
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const open = line.match(/^\s*```([a-zA-Z0-9_-]+)\s*(.*)$/);
    if (!open) { i += 1; continue; }
    const lang = open[1].toLowerCase();
    const attr = open[2] || '';
    const bodyLines = [];
    i += 1;
    let found = false;
    while (i < lines.length) {
      if (/^\s*```\s*$/.test(lines[i])) { found = true; i += 1; break; }
      bodyLines.push(lines[i]);
      i += 1;
    }
    if (!found) break;
    blocks.push({ lang, body: bodyLines.join('\n'), attr });
  }
  return blocks;
}

function normaliseTitle(raw, fallback) {
  const text = String(raw || '').trim();
  const titleMatch = text.match(/title\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
  const filenameMatch = text.match(/filename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
  const raw1 = titleMatch ? (titleMatch[1] || titleMatch[2] || titleMatch[3]) : null;
  const raw2 = filenameMatch ? (filenameMatch[1] || filenameMatch[2] || filenameMatch[3]) : null;
  return raw1 || raw2 || fallback;
}

export function defaultTitle(kind, index) {
  const n = index + 1;
  if (kind === 'html') return `HTML preview ${n}`;
  if (kind === 'svg') return `SVG ${n}`;
  if (kind === 'mermaid') return `Diagram ${n}`;
  if (kind === 'react') return `React component ${n}`;
  if (kind === 'javascript') return `JavaScript ${n}`;
  if (kind === 'python') return `Python script ${n}`;
  if (kind === 'csv') return `Table ${n}`;
  return `Artifact ${n}`;
}

export function detectArtifactsInText(text) {
  return parseCodeFences(text)
    .map((block, index) => {
      const kind = KIND_MAP[block.lang];
      if (!kind) return null;
      return {
        kind,
        lang: block.lang,
        code: block.body,
        title: normaliseTitle(block.attr, defaultTitle(kind, index))
      };
    })
    .filter(Boolean);
}

// ─── <artifact> tag markers ─────────────────────────────────────────────────
// When the "artifacts markers" mode is on the model is instructed to wrap
// substantial, iteration-worthy outputs in <artifact id="…" type="…"
// title="…" [version="…"]>…body…</artifact>. The body can contain anything,
// including code fences. These take precedence over fence auto-detection.

const ARTIFACT_TAG_RE = /<artifact\b([^>]*)>([\s\S]*?)<\/artifact>/gi;

function readAttr(attrString, name) {
  const re = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = String(attrString || '').match(re);
  if (!m) return null;
  return m[1] != null ? m[1] : (m[2] != null ? m[2] : (m[3] != null ? m[3] : null));
}

function resolveKind(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (!t) return null;
  if (SUPPORTED_KINDS.has(t)) return t;
  if (KIND_MAP[t]) return KIND_MAP[t];
  return null;
}

function trimLeadingNewlines(s) {
  const str = String(s == null ? '' : s);
  return str.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
}

// Parse all well-formed <artifact> tags out of an assistant-message text.
// Returns [{ id, kind, type, title, body, lang, version, start, end }] in
// source order; invalid/unknown types are skipped.
export function parseArtifactMarkers(text) {
  const out = [];
  if (!text || typeof text !== 'string') return out;
  const re = new RegExp(ARTIFACT_TAG_RE.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    const [full, attrString, body] = m;
    const id = readAttr(attrString, 'id');
    const rawType = readAttr(attrString, 'type');
    const kind = resolveKind(rawType);
    if (!id || !kind) continue; // tag is ours to render only if id + recognised type
    const title = readAttr(attrString, 'title') || defaultTitle(kind, out.length);
    const versionAttr = readAttr(attrString, 'version');
    const version = versionAttr && /^\d+$/.test(versionAttr) ? Number(versionAttr) : null;
    out.push({
      id: String(id),
      kind,
      type: rawType,
      lang: rawType,
      title: String(title),
      body: trimLeadingNewlines(body),
      version,
      start: m.index,
      end: m.index + full.length,
      raw: full
    });
  }
  return out;
}

// Public helper for callers that want a flat "artifacts" list for a single
// text blob (markers preferred, fences fallback).
export function detectArtifactsAllModes(text) {
  const markers = parseArtifactMarkers(text);
  if (markers.length) {
    return markers.map((m) => ({
      id: m.id,
      kind: m.kind,
      lang: m.lang,
      title: m.title,
      code: m.body,
      fromMarker: true
    }));
  }
  return detectArtifactsInText(text).map((a) => ({ ...a, fromMarker: false }));
}

function extractAssistantText(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n');
}

// Walk the transcript collecting artifacts. Markers with a given `id` are
// deduplicated across turns — the latest occurrence's body wins, messageIndex
// points at the latest mention (so "Reveal in conversation" lands on the most
// recent edit). Fence-detected artifacts retain their message-scoped ids.
export function collectFromTranscript(transcript) {
  const messages = Array.isArray(transcript) ? transcript : [];
  const order = []; // preserves first-seen order for UI stability
  const byId = new Map(); // id → artifact record

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    const role = String(message?.role || '').toLowerCase();
    if (!role.includes('assistant')) continue;
    const text = extractAssistantText(message);
    if (!text) continue;

    const markers = parseArtifactMarkers(text);
    if (markers.length) {
      // Explicit markers win — skip fence detection on this message.
      for (const m of markers) {
        const prev = byId.get(m.id);
        if (prev) {
          // Same artifact, later turn → update content & messageIndex but keep order.
          prev.code = m.body;
          prev.kind = m.kind;
          prev.lang = m.lang;
          prev.title = m.title || prev.title;
          prev.messageIndex = i;
          prev.fromMarker = true;
        } else {
          const record = {
            id: m.id,
            messageIndex: i,
            kind: m.kind,
            lang: m.lang,
            code: m.body,
            title: m.title,
            fromMarker: true
          };
          byId.set(m.id, record);
          order.push(m.id);
        }
      }
      continue;
    }

    // No markers in this turn → fence fallback (legacy / plain responses).
    const fenceArtifacts = detectArtifactsInText(text);
    for (let j = 0; j < fenceArtifacts.length; j += 1) {
      const id = `artifact-${i}-${j}`;
      const record = {
        id,
        messageIndex: i,
        fromMarker: false,
        ...fenceArtifacts[j]
      };
      byId.set(id, record);
      order.push(id);
    }
  }

  return order.map((id) => byId.get(id));
}

// ─── sandbox preview HTML builders ───────────────────────────────────────────

const DEFAULT_MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
const DEFAULT_BABEL_CDN = 'https://unpkg.com/@babel/standalone/babel.min.js';
const DEFAULT_PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js';

// Shared pan/zoom runtime for diagram iframes (svg, mermaid). The iframe body
// contains a #stage viewport and a #canvas transform layer; this script wires
// up pointer drag to pan, wheel to cursor-anchored zoom, dblclick/0 to reset,
// +/-/arrow/F/1 keys, a HUD, and a host postMessage API:
//   host→frame  {type:"artifact:set-zoom", zoom}    — set zoom percentage
//   host→frame  {type:"artifact:reset-view"}        — fit to stage
//   frame→host  {type:"artifact:zoom-changed", zoom} — echo after changes
// `window.__diagramFit()` is exposed so async renderers (mermaid.run) can
// re-center once the real content size is known.
const PAN_ZOOM_SCRIPT = [
  '(function(){',
  'const stage=document.getElementById("stage");',
  'const canvas=document.getElementById("canvas");',
  'const label=document.getElementById("zoom-label");',
  'const sizeEl=document.getElementById("diagram-size");',
  'const hintEl=document.getElementById("diagram-hint");',
  'if(!stage||!canvas)return;',
  'const reduceMotion=window.matchMedia("(prefers-reduced-motion:reduce)").matches;',
  'let tx=0,ty=0,scale=1;',
  'const MIN=0.05,MAX=16;',
  'let lastAnnounced=-1,suppressAnnounce=false;',
  'function announce(){',
  '  const z=Math.round(scale*100);',
  '  if(label)label.textContent=z+"%";',
  '  if(suppressAnnounce)return;',
  '  if(z===lastAnnounced)return;',
  '  lastAnnounced=z;',
  '  try{window.parent&&window.parent.postMessage({type:"artifact:zoom-changed",zoom:z},"*");}catch(e){}',
  '}',
  'function apply(){',
  '  canvas.style.transform="translate("+tx+"px,"+ty+"px) scale("+scale+")";',
  '  announce();',
  '}',
  'function withSmoothTransform(fn){',
  '  if(reduceMotion){fn();return;}',
  '  canvas.classList.add("smooth");',
  '  fn();',
  '  setTimeout(()=>canvas.classList.remove("smooth"),220);',
  '}',
  'function measureCanvas(){',
  '  const prev=canvas.style.transform;',
  '  canvas.style.transform="translate(0px,0px) scale(1)";',
  '  const r=canvas.getBoundingClientRect();',
  '  canvas.style.transform=prev;',
  '  return r;',
  '}',
  'let naturalSize=null;',
  'function reportNaturalSize(){',
  '  const svgEl=canvas.querySelector("svg");',
  '  let w=0,h=0;',
  '  if(svgEl){',
  '    const vb=svgEl.viewBox&&svgEl.viewBox.baseVal;',
  '    if(vb&&vb.width&&vb.height){w=vb.width;h=vb.height;}',
  '    if(!w||!h){const r=svgEl.getBoundingClientRect();w=r.width;h=r.height;}',
  '  }',
  '  if(w&&h){naturalSize={w:Math.round(w),h:Math.round(h)};if(sizeEl)sizeEl.textContent=naturalSize.w+"×"+naturalSize.h;}',
  '}',
  'function fit(){',
  '  const sRect=stage.getBoundingClientRect();',
  '  const cRect=measureCanvas();',
  '  if(cRect.width<=0||cRect.height<=0){tx=0;ty=0;scale=1;apply();return;}',
  '  const PAD=0.92;',
  '  const UPSCALE_CAP=2;',
  '  const fitScale=Math.min(',
  '    (sRect.width*PAD)/cRect.width,',
  '    (sRect.height*PAD)/cRect.height,',
  '    UPSCALE_CAP',
  '  );',
  '  const next=Math.max(MIN,fitScale);',
  '  withSmoothTransform(()=>{',
  '    scale=next;',
  '    tx=(sRect.width-cRect.width*scale)/2;',
  '    ty=(sRect.height-cRect.height*scale)/2;',
  '    apply();',
  '  });',
  '}',
  'function actualSize(){',
  '  const sRect=stage.getBoundingClientRect();',
  '  const cRect=measureCanvas();',
  '  withSmoothTransform(()=>{',
  '    scale=1;',
  '    tx=(sRect.width-cRect.width)/2;',
  '    ty=(sRect.height-cRect.height)/2;',
  '    apply();',
  '  });',
  '}',
  'function zoomAt(mx,my,factor,smooth){',
  '  const old=scale;',
  '  const ns=Math.max(MIN,Math.min(MAX,scale*factor));',
  '  if(ns===old)return;',
  '  const run=()=>{scale=ns;tx=mx-(mx-tx)*(scale/old);ty=my-(my-ty)*(scale/old);apply();};',
  '  if(smooth){withSmoothTransform(run);}else{run();}',
  '}',
  // Pointer drag to pan
  'let dragging=false,lastX=0,lastY=0,pid=null;',
  'stage.addEventListener("pointerdown",(e)=>{',
  '  if(e.target.closest(".diagram-hud"))return;',
  '  if(e.target.closest(".diagram-status"))return;',
  '  if(e.pointerType==="mouse"&&e.button!==0)return;',
  '  dragging=true;lastX=e.clientX;lastY=e.clientY;pid=e.pointerId;',
  '  try{stage.setPointerCapture(pid);}catch(err){}',
  '  stage.classList.add("dragging");',
  '  e.preventDefault();',
  '  try{stage.focus({preventScroll:true});}catch(err){}',
  '});',
  'stage.addEventListener("pointermove",(e)=>{',
  '  if(!dragging||e.pointerId!==pid)return;',
  '  tx+=e.clientX-lastX;ty+=e.clientY-lastY;',
  '  lastX=e.clientX;lastY=e.clientY;',
  '  apply();',
  '});',
  'function endDrag(){if(!dragging)return;dragging=false;stage.classList.remove("dragging");try{stage.releasePointerCapture(pid);}catch(err){}pid=null;}',
  'stage.addEventListener("pointerup",endDrag);',
  'stage.addEventListener("pointercancel",endDrag);',
  'stage.addEventListener("lostpointercapture",endDrag);',
  // Wheel to zoom (cursor-anchored). Ctrl/meta+wheel zooms faster for trackpads.
  'stage.addEventListener("wheel",(e)=>{',
  '  e.preventDefault();',
  '  const sRect=stage.getBoundingClientRect();',
  '  const mx=e.clientX-sRect.left,my=e.clientY-sRect.top;',
  '  const unit=e.deltaMode===1?16:(e.deltaMode===2?100:1);',
  '  const speed=(e.ctrlKey||e.metaKey)?0.003:0.0015;',
  '  const factor=Math.exp(-e.deltaY*unit*speed);',
  '  zoomAt(mx,my,factor,false);',
  '},{passive:false});',
  // Double-click to reset
  'stage.addEventListener("dblclick",(e)=>{',
  '  if(e.target.closest(".diagram-hud"))return;',
  '  if(e.target.closest(".diagram-status"))return;',
  '  fit();',
  '});',
  // Keyboard shortcuts when stage has focus
  'stage.addEventListener("keydown",(e)=>{',
  '  const step=e.shiftKey?80:30;',
  '  if(e.key==="ArrowLeft"){tx+=step;apply();e.preventDefault();}',
  '  else if(e.key==="ArrowRight"){tx-=step;apply();e.preventDefault();}',
  '  else if(e.key==="ArrowUp"){ty+=step;apply();e.preventDefault();}',
  '  else if(e.key==="ArrowDown"){ty-=step;apply();e.preventDefault();}',
  '  else if(e.key==="+"||e.key==="="){const r=stage.getBoundingClientRect();zoomAt(r.width/2,r.height/2,1.2,true);e.preventDefault();}',
  '  else if(e.key==="-"||e.key==="_"){const r=stage.getBoundingClientRect();zoomAt(r.width/2,r.height/2,1/1.2,true);e.preventDefault();}',
  '  else if(e.key==="0"||e.key.toLowerCase()==="f"){fit();e.preventDefault();}',
  '  else if(e.key==="1"){actualSize();e.preventDefault();}',
  '});',
  // HUD buttons
  'function hudZoom(f){const r=stage.getBoundingClientRect();zoomAt(r.width/2,r.height/2,f,true);}',
  'const _zin=document.getElementById("btn-zoom-in");',
  'const _zout=document.getElementById("btn-zoom-out");',
  'const _zfit=document.getElementById("btn-fit");',
  'const _z100=document.getElementById("btn-actual");',
  'const _zrs=document.getElementById("btn-reset");',
  'if(_zin)_zin.addEventListener("click",()=>hudZoom(1.25));',
  'if(_zout)_zout.addEventListener("click",()=>hudZoom(1/1.25));',
  'if(_zfit)_zfit.addEventListener("click",fit);',
  'if(_z100)_z100.addEventListener("click",actualSize);',
  'if(_zrs)_zrs.addEventListener("click",fit);',
  // Host message API
  'window.addEventListener("message",(ev)=>{',
  '  const d=ev.data;if(!d||typeof d!=="object")return;',
  '  if(d.type==="artifact:set-zoom"){',
  '    const ns=Math.max(MIN,Math.min(MAX,(Number(d.zoom)||100)/100));',
  '    if(scale===ns)return;',
  '    const r=stage.getBoundingClientRect();',
  '    suppressAnnounce=true;',
  '    zoomAt(r.width/2,r.height/2,ns/scale,true);',
  '    suppressAnnounce=false;',
  '  } else if(d.type==="artifact:reset-view"){fit();}',
  '});',
  'window.addEventListener("resize",()=>{apply();});',
  // Fade the onboarding hint after a moment
  'if(hintEl){setTimeout(()=>{hintEl.classList.add("dim");},2600);}',
  'window.__diagramFit=()=>{reportNaturalSize();fit();};',
  'window.__diagramReportSize=reportNaturalSize;',
  'requestAnimationFrame(()=>{reportNaturalSize();fit();});',
  '})();'
].join('');

// Static chrome for diagram iframes: stage + canvas + HUD + status footer.
// The caller supplies the body HTML that ends up inside #canvas (raw SVG for
// `svg`, a `<pre class="mermaid">` for `mermaid`).
function buildDiagramFrame({ contentHtml, extraModule, readyKind }) {
  const css = [
    // Base
    '*{box-sizing:border-box;}',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;',
    'font-family:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Liberation Sans",system-ui,sans-serif;',
    '-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;',
    'color:#0f172a;background:#f6f7fb;}',
    '@media(prefers-color-scheme:dark){html,body{color:#e2e8f0;background:#0b1220;}}',
    // Stage — pannable viewport with a dot-grid background for spatial sense.
    '.diagram-stage{position:absolute;inset:0;overflow:hidden;cursor:grab;',
    'touch-action:none;outline:none;',
    'background-color:#f6f7fb;',
    'background-image:radial-gradient(circle at 1px 1px,rgba(15,23,42,0.08) 1px,transparent 0);',
    'background-size:22px 22px;}',
    '@media(prefers-color-scheme:dark){.diagram-stage{',
    'background-color:#0b1220;',
    'background-image:radial-gradient(circle at 1px 1px,rgba(226,232,240,0.08) 1px,transparent 0);}}',
    '.diagram-stage:focus-visible{outline:2px solid #60a5fa;outline-offset:-2px;}',
    '.diagram-stage.dragging{cursor:grabbing;}',
    // Vignette for depth
    '.diagram-stage::after{content:"";position:absolute;inset:0;pointer-events:none;',
    'background:radial-gradient(ellipse at center,transparent 55%,rgba(15,23,42,0.06) 100%);}',
    '@media(prefers-color-scheme:dark){.diagram-stage::after{background:radial-gradient(ellipse at center,transparent 55%,rgba(0,0,0,0.35) 100%);}}',
    // Canvas — the transformed layer that holds the diagram card.
    '.diagram-canvas{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;',
    'display:inline-block;padding:0;}',
    '.diagram-canvas.smooth{transition:transform 200ms cubic-bezier(0.22,0.61,0.36,1);}',
    '@media(prefers-reduced-motion:reduce){.diagram-canvas.smooth{transition:none;}}',
    // Diagram "card" wrapping the rendered SVG for visual weight.
    '.diagram-card{display:inline-block;padding:28px 32px;border-radius:14px;',
    'background:#ffffff;box-shadow:0 1px 2px rgba(15,23,42,0.06),0 12px 32px rgba(15,23,42,0.08);',
    'border:1px solid rgba(15,23,42,0.06);}',
    '@media(prefers-color-scheme:dark){.diagram-card{background:#0f172a;',
    'box-shadow:0 1px 2px rgba(0,0,0,0.4),0 12px 40px rgba(0,0,0,0.5);',
    'border:1px solid rgba(148,163,184,0.12);}}',
    // Mermaid element + SVG sizing. Let SVGs render at natural size — pan/zoom
    // handles viewport concerns. Crisper text rendering.
    '.mermaid{display:block;margin:0;background:transparent;}',
    '.mermaid svg,.diagram-canvas svg{display:block;max-width:none;height:auto;',
    'shape-rendering:geometricPrecision;text-rendering:optimizeLegibility;}',
    '.mermaid svg text,.diagram-canvas svg text{font-family:inherit;}',
    // HUD — floating toolbar
    '.diagram-hud{position:absolute;bottom:14px;right:14px;display:inline-flex;align-items:center;gap:2px;',
    'background:rgba(255,255,255,0.94);padding:4px;border-radius:10px;',
    'box-shadow:0 1px 2px rgba(15,23,42,0.08),0 6px 20px rgba(15,23,42,0.12);',
    'border:1px solid rgba(15,23,42,0.06);',
    'font:500 12px/1 "Inter",-apple-system,system-ui,sans-serif;color:#334155;user-select:none;z-index:3;',
    'backdrop-filter:saturate(140%) blur(8px);-webkit-backdrop-filter:saturate(140%) blur(8px);}',
    '@media(prefers-color-scheme:dark){.diagram-hud{background:rgba(15,23,42,0.92);color:#cbd5e1;',
    'border:1px solid rgba(148,163,184,0.12);box-shadow:0 1px 2px rgba(0,0,0,0.6),0 6px 20px rgba(0,0,0,0.4);}}',
    '.diagram-hud .sep{width:1px;height:18px;background:rgba(15,23,42,0.1);margin:0 4px;}',
    '@media(prefers-color-scheme:dark){.diagram-hud .sep{background:rgba(148,163,184,0.18);}}',
    '.diagram-hud button{border:none;background:transparent;cursor:pointer;color:inherit;',
    'font:500 12px/1 inherit;padding:6px 10px;border-radius:6px;min-width:28px;',
    'transition:background 120ms ease,transform 120ms ease;}',
    '.diagram-hud button:hover{background:rgba(15,23,42,0.08);}',
    '.diagram-hud button:active{transform:translateY(1px);}',
    '@media(prefers-color-scheme:dark){.diagram-hud button:hover{background:rgba(226,232,240,0.10);}}',
    '.diagram-hud button.icon{font-size:15px;padding:4px 10px;}',
    '#zoom-label{min-width:52px;text-align:center;font-variant-numeric:tabular-nums;padding:0 4px;',
    'color:#475569;font-weight:600;}',
    '@media(prefers-color-scheme:dark){#zoom-label{color:#cbd5e1;}}',
    // Status footer — zoom % + size + hint
    '.diagram-status{position:absolute;left:14px;bottom:14px;display:inline-flex;align-items:center;gap:10px;',
    'padding:6px 12px;border-radius:999px;background:rgba(255,255,255,0.86);',
    'border:1px solid rgba(15,23,42,0.06);box-shadow:0 1px 2px rgba(15,23,42,0.04);',
    'font:500 11.5px/1 "Inter",system-ui,sans-serif;color:#475569;user-select:none;',
    'z-index:3;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);pointer-events:none;}',
    '@media(prefers-color-scheme:dark){.diagram-status{background:rgba(15,23,42,0.86);color:#94a3b8;',
    'border:1px solid rgba(148,163,184,0.12);}}',
    '.diagram-status .dot{width:5px;height:5px;border-radius:50%;background:#94a3b8;}',
    '#diagram-size{font-variant-numeric:tabular-nums;}',
    '#diagram-size:empty{display:none;}',
    '#diagram-size:empty + .dot{display:none;}',
    '#diagram-hint{opacity:0.9;transition:opacity 800ms ease;}',
    '#diagram-hint.dim{opacity:0.45;}',
    '@media(prefers-reduced-motion:reduce){#diagram-hint{transition:none;}}',
    // Error banner
    '#mer-err{position:absolute;top:14px;left:14px;right:14px;display:none;margin:0;padding:14px 18px;',
    'border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;',
    'font-size:12.5px;font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
    'white-space:pre-wrap;word-break:break-word;z-index:4;',
    'box-shadow:0 6px 20px rgba(185,28,28,0.15);}',
    '@media(prefers-color-scheme:dark){#mer-err{background:#450a0a;border-color:#7f1d1d;color:#fecaca;}}'
  ].join('');

  return [
    '<!doctype html><html><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    // Inter for crisp, dense diagram labels.
    '<link rel="preconnect" href="https://fonts.googleapis.com" crossorigin>',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link rel="stylesheet" ',
    'href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap">',
    '<style>', css, '</style>',
    '</head><body>',
    '<div class="diagram-stage" id="stage" tabindex="0" role="application" ',
    'aria-label="Diagram — drag to pan, scroll to zoom, F or double-click to fit, 1 for actual size">',
    '<div class="diagram-canvas" id="canvas">',
    '<div class="diagram-card">', contentHtml, '</div>',
    '</div>',
    '</div>',
    '<pre id="mer-err"></pre>',
    '<div class="diagram-status" aria-hidden="true">',
    '<span id="diagram-size"></span>',
    '<span class="dot" aria-hidden="true"></span>',
    '<span id="diagram-hint">Drag to pan · Scroll to zoom · <kbd>F</kbd> fit · <kbd>1</kbd> actual size</span>',
    '</div>',
    '<div class="diagram-hud" role="toolbar" aria-label="Diagram controls">',
    '<button type="button" id="btn-fit" title="Fit to view (F)" aria-label="Fit to view">Fit</button>',
    '<button type="button" id="btn-actual" title="Actual size (1)" aria-label="Actual size">1:1</button>',
    '<span class="sep" aria-hidden="true"></span>',
    '<button type="button" id="btn-zoom-out" class="icon" title="Zoom out (−)" aria-label="Zoom out">−</button>',
    '<span id="zoom-label" aria-live="polite">100%</span>',
    '<button type="button" id="btn-zoom-in" class="icon" title="Zoom in (+)" aria-label="Zoom in">+</button>',
    '<span class="sep" aria-hidden="true"></span>',
    '<button type="button" id="btn-reset" title="Reset view (0 or double-click)" aria-label="Reset view">Reset</button>',
    '</div>',
    '<script type="module">',
    PAN_ZOOM_SCRIPT,
    extraModule || '',
    extraModule ? '' : ('window.parent&&window.parent.postMessage({type:"artifact:ready",kind:' + JSON.stringify(readyKind) + ',ok:true},"*");'),
    '<\/script>',
    '</body></html>'
  ].join('');
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function jsStr(s) {
  return JSON.stringify(String(s == null ? '' : s));
}

function buildReactPreview(code, babelCdn) {
  const src = String(code || '');
  const hasRootRender = /ReactDOM\s*\.\s*render\s*\(|createRoot\s*\(/.test(src);
  const hasAppFunction = /function\s+App\s*\(|const\s+App\s*=/.test(src);

  let bootstrap;
  if (hasRootRender) {
    bootstrap = src;
  } else if (hasAppFunction) {
    bootstrap = src + '\n;(function(){\n' +
      'const _root = ReactDOM.createRoot(document.getElementById("root"));\n' +
      '_root.render(React.createElement(App));\n' +
      '})();';
  } else {
    bootstrap = '(function(){\n' +
      'const _root = ReactDOM.createRoot(document.getElementById("root"));\n' +
      '_root.render(React.createElement(() => {\n' +
      src + '\n' +
      '}));\n' +
      '})();';
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#fff;}
@media(prefers-color-scheme:dark){body{background:#1e1e1e;color:#e0e0e0;}}
#root{padding:16px;}
#_err{display:none;margin:12px;padding:12px 16px;border-radius:6px;background:#fff0f0;
  border:1px solid #fca5a5;color:#dc2626;font-size:12.5px;font-family:monospace;
  white-space:pre-wrap;word-break:break-word;}
</style>
</head>
<body>
<div id="_err"></div>
<div id="root" style="padding:16px"></div>
<script src=${JSON.stringify(babelCdn)}></script>
<script>
window.addEventListener('error', function(e){
  var el=document.getElementById('_err');
  el.style.display='block';
  el.textContent='Error: '+(e.message||String(e));
});
</script>
<script type="text/babel" data-presets="react">
try {
${bootstrap}
} catch(e) {
  var el = document.getElementById('_err');
  el.style.display = 'block';
  el.textContent = 'Compile/runtime error: ' + (e && e.message ? e.message : String(e));
}
</script>
</body>
</html>`;
}

function buildJavaScriptPreview(code) {
  const src = String(code || '');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#1e1e1e;color:#d4d4d4;padding:0;display:flex;flex-direction:column;}
#output{flex:1;overflow:auto;padding:16px;font-family:"Cascadia Code","Fira Mono",monospace;font-size:13px;
  white-space:pre-wrap;word-break:break-word;line-height:1.6;}
.line-log{color:#d4d4d4;}
.line-warn{color:#e5c07b;}
.line-error{color:#e06c75;}
.line-info{color:#61afef;}
.line-return{color:#98c379;border-top:1px solid #333;margin-top:8px;padding-top:8px;}
</style>
</head>
<body>
<div id="output"></div>
<script>
(function(){
  var out = document.getElementById('output');
  function append(cls, args) {
    var div = document.createElement('div');
    div.className = cls;
    div.textContent = args.map(function(a){
      if (a === null) return 'null';
      if (a === undefined) return 'undefined';
      if (typeof a === 'object') {
        try { return JSON.stringify(a, null, 2); } catch(e) { return String(a); }
      }
      return String(a);
    }).join(' ');
    out.appendChild(div);
  }
  var _log = console.log.bind(console);
  var _warn = console.warn.bind(console);
  var _error = console.error.bind(console);
  var _info = console.info.bind(console);
  var _table = console.table ? console.table.bind(console) : function(){};
  console.log = function(){ append('line-log', Array.from(arguments)); _log.apply(console, arguments); };
  console.warn = function(){ append('line-warn', Array.from(arguments)); _warn.apply(console, arguments); };
  console.error = function(){ append('line-error', Array.from(arguments)); _error.apply(console, arguments); };
  console.info = function(){ append('line-info', Array.from(arguments)); _info.apply(console, arguments); };
  console.table = function(data){
    if (data && typeof data === 'object') {
      var rows = Array.isArray(data) ? data : Object.entries(data).map(function(e){ return Object.assign({_key:e[0]}, e[1]); });
      if (rows.length) {
        var keys = Object.keys(rows[0]);
        var lines = [keys.join('\\t')];
        rows.forEach(function(r){ lines.push(keys.map(function(k){ return r[k]; }).join('\\t')); });
        append('line-log', [lines.join('\\n')]);
        _table.apply(console, arguments);
        return;
      }
    }
    append('line-log', [String(data)]);
    _table.apply(console, arguments);
  };
  try {
    var _result = (function(){
${src}
    })();
    if (_result !== undefined) {
      append('line-return', ['↳ ' + (typeof _result === 'object' ? JSON.stringify(_result, null, 2) : String(_result))]);
    }
  } catch(e) {
    append('line-error', ['Uncaught ' + (e && e.stack ? e.stack : String(e))]);
  }
})();
</script>
</body>
</html>`;
}

function buildPythonPreview(code, pyodideCdn) {
  const safeSrc = jsStr(String(code || ''));
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#1e1e1e;color:#d4d4d4;display:flex;flex-direction:column;}
#loader{padding:24px;text-align:center;color:#888;font-size:14px;}
#loader .spinner{display:inline-block;width:20px;height:20px;border:2px solid #444;
  border-top-color:#61afef;border-radius:50%;animation:spin 0.8s linear infinite;margin-right:8px;vertical-align:middle;}
@keyframes spin{to{transform:rotate(360deg);}}
#output{flex:1;overflow:auto;padding:16px;font-family:"Cascadia Code","Fira Mono",monospace;font-size:13px;
  white-space:pre-wrap;word-break:break-word;line-height:1.6;display:none;}
.line-stdout{color:#d4d4d4;}
.line-error{color:#e06c75;}
#controls{padding:8px 16px;border-top:1px solid #333;display:none;}
#run-again{background:#3a3a3a;border:1px solid #555;color:#d4d4d4;padding:6px 14px;
  border-radius:4px;cursor:pointer;font-size:13px;}
#run-again:hover{background:#4a4a4a;}
</style>
</head>
<body>
<div id="loader"><span class="spinner"></span>Loading Python runtime…</div>
<div id="output"></div>
<div id="controls"><button id="run-again" type="button">Run again</button></div>
<script src=${JSON.stringify(pyodideCdn)}></script>
<script>
var pyCode = ${safeSrc};
var pyodideInstance = null;
var out = document.getElementById('output');
var loader = document.getElementById('loader');
var controls = document.getElementById('controls');

function append(cls, text) {
  var div = document.createElement('div');
  div.className = cls;
  div.textContent = text;
  out.appendChild(div);
}

async function runCode() {
  out.innerHTML = '';
  try {
    pyodideInstance.setStdout({ batched: function(text){ append('line-stdout', text); } });
    pyodideInstance.setStderr({ batched: function(text){ append('line-error', text); } });
    await pyodideInstance.runPythonAsync(pyCode);
  } catch(e) {
    append('line-error', String(e && e.message ? e.message : e));
  }
}

async function init() {
  try {
    pyodideInstance = await loadPyodide();
    loader.style.display = 'none';
    out.style.display = 'block';
    controls.style.display = 'block';
    await runCode();
  } catch(e) {
    loader.textContent = 'Failed to load Python runtime: ' + String(e);
  }
}

document.getElementById('run-again').addEventListener('click', function(){ runCode(); });
init();
</script>
</body>
</html>`;
}

function buildCsvPreview(code) {
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuote = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const next = s[i + 1];
      if (inQuote) {
        if (ch === '"' && next === '"') { field += '"'; i++; }
        else if (ch === '"') { inQuote = false; }
        else { field += ch; }
      } else {
        if (ch === '"') { inQuote = true; }
        else if (ch === ',') { row.push(field); field = ''; }
        else if (ch === '\n' || (ch === '\r' && next === '\n')) {
          row.push(field); field = '';
          if (row.some(f => f !== '') || rows.length) rows.push(row);
          row = [];
          if (ch === '\r') i++;
        } else if (ch === '\r') {
          row.push(field); field = '';
          if (row.some(f => f !== '') || rows.length) rows.push(row);
          row = [];
        } else { field += ch; }
      }
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  const rows = parseCsv(String(code || ''));
  const headers = rows.length ? rows[0] : [];
  const dataRows = rows.slice(1);

  const theadHtml = '<tr>' + headers.map((h, i) =>
    `<th data-col="${i}" tabindex="0" role="columnheader" aria-sort="none">${esc(h)}<span class="sort-ind"></span></th>`
  ).join('') + '</tr>';

  const tbodyHtml = dataRows.map(row =>
    '<tr>' + headers.map((_, i) => `<td>${esc(row[i] == null ? '' : row[i])}</td>`).join('') + '</tr>'
  ).join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;font-family:system-ui,sans-serif;font-size:13px;}
body{background:#fff;color:#111;padding:8px;}
@media(prefers-color-scheme:dark){
  body{background:#1e1e1e;color:#d4d4d4;}
  table{border-color:#444;}
  th{background:#2d2d2d;color:#abb2bf;border-color:#444;}
  td{border-color:#333;}
  tr:nth-child(even) td{background:#252526;}
  tr:hover td{background:#2a2d2e;}
}
table{width:100%;border-collapse:collapse;border:1px solid #ddd;}
th,td{padding:6px 10px;text-align:left;border:1px solid #ddd;max-width:300px;word-break:break-word;}
th{background:#f4f4f5;font-weight:600;cursor:pointer;user-select:none;white-space:nowrap;position:sticky;top:0;z-index:1;}
th:hover{background:#e8e8e9;}
tr:nth-child(even) td{background:#f9fafb;}
tr:hover td{background:#f0f7ff;}
.sort-ind{margin-left:6px;font-size:10px;color:#888;}
th[aria-sort="ascending"] .sort-ind::after{content:" ▲";}
th[aria-sort="descending"] .sort-ind::after{content:" ▼";}
th[aria-sort="none"] .sort-ind::after{content:" ▲▼";opacity:0.3;}
#rowcount{margin-top:8px;color:#888;font-size:12px;}
</style>
</head>
<body>
<div style="overflow:auto;">
<table id="csv-table">
<thead>${theadHtml}</thead>
<tbody id="csv-body">${tbodyHtml}</tbody>
</table>
</div>
<div id="rowcount">${dataRows.length} row${dataRows.length === 1 ? '' : 's'}</div>
<script>
(function(){
  var table = document.getElementById('csv-table');
  var tbody = document.getElementById('csv-body');
  var headers = table.querySelectorAll('thead th');
  var sortState = {col: -1, dir: 'none'};
  var originalRows = Array.from(tbody.querySelectorAll('tr')).map(function(r){
    return {el: r, cells: Array.from(r.querySelectorAll('td')).map(function(td){ return td.textContent; })};
  });

  function sortBy(col) {
    if (sortState.col === col) {
      sortState.dir = sortState.dir === 'ascending' ? 'descending' : 'ascending';
    } else {
      sortState.col = col;
      sortState.dir = 'ascending';
    }
    headers.forEach(function(th, i){
      th.setAttribute('aria-sort', i === col ? sortState.dir : 'none');
    });
    var sorted = originalRows.slice().sort(function(a, b){
      var av = a.cells[col] || '';
      var bv = b.cells[col] || '';
      var an = parseFloat(av), bn = parseFloat(bv);
      var cmp = (!isNaN(an) && !isNaN(bn)) ? (an - bn) : av.localeCompare(bv);
      return sortState.dir === 'ascending' ? cmp : -cmp;
    });
    tbody.innerHTML = '';
    sorted.forEach(function(r){ tbody.appendChild(r.el); });
  }

  headers.forEach(function(th, i){
    th.addEventListener('click', function(){ sortBy(i); });
    th.addEventListener('keydown', function(e){ if(e.key==='Enter'||e.key===' '){ sortBy(i); e.preventDefault(); } });
  });
})();
</script>
</body>
</html>`;
}

export function buildPreviewHtml({ kind, code }, {
  mermaidCdn = DEFAULT_MERMAID_CDN,
  babelCdn = DEFAULT_BABEL_CDN,
  pyodideCdn = DEFAULT_PYODIDE_CDN
} = {}) {
  if (kind === 'html') return code;

  if (kind === 'svg') {
    return buildDiagramFrame({
      contentHtml: String(code || ''),
      extraModule: '',
      readyKind: 'svg'
    });
  }

  if (kind === 'mermaid') {
    const safeBody = String(code || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const esmUrl = mermaidCdn.endsWith('.min.js') ? mermaidCdn.slice(0, -7) + '.esm.min.mjs' : mermaidCdn;
    // Mermaid theme tuned for legibility: Inter at 16px, generous padding,
    // higher-contrast node colours, and htmlLabels so text wraps naturally.
    const MERMAID_FONT = '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", system-ui, sans-serif';
    const themeVars = (dark) => ({
      fontFamily: MERMAID_FONT,
      fontSize: '16px',
      primaryColor: dark ? '#1e293b' : '#ffffff',
      primaryTextColor: dark ? '#f1f5f9' : '#0f172a',
      primaryBorderColor: dark ? '#475569' : '#94a3b8',
      secondaryColor: dark ? '#334155' : '#f1f5f9',
      secondaryTextColor: dark ? '#e2e8f0' : '#1e293b',
      secondaryBorderColor: dark ? '#64748b' : '#cbd5e1',
      tertiaryColor: dark ? '#0f172a' : '#f8fafc',
      tertiaryTextColor: dark ? '#cbd5e1' : '#334155',
      tertiaryBorderColor: dark ? '#475569' : '#cbd5e1',
      lineColor: dark ? '#94a3b8' : '#475569',
      textColor: dark ? '#e2e8f0' : '#0f172a',
      mainBkg: dark ? '#1e293b' : '#ffffff',
      secondBkg: dark ? '#334155' : '#f1f5f9',
      background: dark ? '#0f172a' : '#ffffff',
      nodeBorder: dark ? '#64748b' : '#94a3b8',
      clusterBkg: dark ? '#0b1220' : '#f8fafc',
      clusterBorder: dark ? '#334155' : '#e2e8f0',
      edgeLabelBackground: dark ? '#0f172a' : '#ffffff',
      noteBkgColor: dark ? '#78350f' : '#fef3c7',
      noteTextColor: dark ? '#fef3c7' : '#78350f',
      noteBorderColor: dark ? '#b45309' : '#fbbf24',
      titleColor: dark ? '#f1f5f9' : '#0f172a',
      // Sequence diagrams
      actorBkg: dark ? '#1e293b' : '#ffffff',
      actorBorder: dark ? '#64748b' : '#94a3b8',
      actorTextColor: dark ? '#f1f5f9' : '#0f172a',
      actorLineColor: dark ? '#475569' : '#cbd5e1',
      signalColor: dark ? '#cbd5e1' : '#334155',
      signalTextColor: dark ? '#e2e8f0' : '#0f172a',
      labelBoxBkgColor: dark ? '#1e293b' : '#ffffff',
      labelBoxBorderColor: dark ? '#64748b' : '#94a3b8',
      labelTextColor: dark ? '#e2e8f0' : '#0f172a',
      activationBkgColor: dark ? '#334155' : '#e2e8f0',
      activationBorderColor: dark ? '#64748b' : '#94a3b8'
    });
    const extraModule = [
      `import mermaid from "${esmUrl}";`,
      'const dark=window.matchMedia("(prefers-color-scheme:dark)").matches;',
      'const MERMAID_FONT=' + JSON.stringify(MERMAID_FONT) + ';',
      'const themeVarsLight=' + JSON.stringify(themeVars(false)) + ';',
      'const themeVarsDark=' + JSON.stringify(themeVars(true)) + ';',
      'mermaid.initialize({',
      '  startOnLoad:false,',
      '  theme:dark?"dark":"base",',
      '  themeVariables:dark?themeVarsDark:themeVarsLight,',
      '  securityLevel:"strict",',
      '  fontFamily:MERMAID_FONT,',
      '  fontSize:16,',
      '  flowchart:{useMaxWidth:false,htmlLabels:true,curve:"basis",padding:18,nodeSpacing:60,rankSpacing:70,diagramPadding:12},',
      '  sequence:{useMaxWidth:false,diagramMarginX:40,diagramMarginY:24,actorMargin:60,width:140,height:48,',
      '    boxMargin:12,boxTextMargin:8,noteMargin:12,messageMargin:40,mirrorActors:true,',
      '    bottomMarginAdj:4,rightAngles:false,showSequenceNumbers:false,',
      '    actorFontFamily:MERMAID_FONT,noteFontFamily:MERMAID_FONT,messageFontFamily:MERMAID_FONT,',
      '    actorFontSize:15,noteFontSize:14,messageFontSize:14},',
      '  gantt:{useMaxWidth:false,fontSize:14,barHeight:22,barGap:6,topPadding:30,leftPadding:80,',
      '    fontFamily:MERMAID_FONT,gridLineStartPadding:36,sectionFontSize:15,numberSectionStyles:4},',
      '  er:{useMaxWidth:false,fontSize:14,diagramPadding:18,layoutDirection:"TB",minEntityWidth:110,minEntityHeight:70,entityPadding:16},',
      '  journey:{useMaxWidth:false,diagramMarginX:40,diagramMarginY:24,leftMargin:150},',
      '  pie:{useMaxWidth:false,textPosition:0.65},',
      '  gitGraph:{useMaxWidth:false,mainBranchName:"main",showCommitLabel:true,rotateCommitLabel:true},',
      '  class:{useMaxWidth:false,diagramPadding:12},',
      '  state:{useMaxWidth:false,diagramPadding:12}',
      '});',
      'let _ok=false;',
      'try{await mermaid.run({querySelector:".mermaid"});_ok=true;}',
      'catch(e){',
      '  const el=document.getElementById("mer-err");',
      '  if(el){el.style.display="block";el.textContent="Diagram error: "+(e&&e.message||String(e));}',
      '  const card=document.querySelector(".diagram-card");if(card)card.style.display="none";',
      '}',
      // After mermaid replaces the <pre> with an <svg>, force intrinsic sizing
      // so our fit() measures the real dimensions (mermaid sometimes sets
      // style="max-width:..." inline which collapses the bounding box when
      // the page is narrower than the diagram).
      'if(_ok){',
      '  const svg=document.querySelector(".mermaid svg");',
      '  if(svg){',
      '    svg.style.maxWidth="none";svg.style.width="";svg.style.height="";',
      '    const vb=svg.viewBox&&svg.viewBox.baseVal;',
      '    if(vb&&vb.width&&vb.height){svg.setAttribute("width",vb.width);svg.setAttribute("height",vb.height);}',
      '  }',
      '}',
      // Host↔frame bridge for rendered-SVG export.
      'window.addEventListener("message",(ev)=>{',
      '  const d=ev.data;if(!d||d.type!=="artifact:get-svg")return;',
      '  const svg=document.querySelector(".mermaid svg");',
      '  const xml=svg?new XMLSerializer().serializeToString(svg):null;',
      '  (ev.source||window.parent).postMessage({type:"artifact:svg",nonce:d.nonce,payload:xml,ok:_ok&&!!xml},"*");',
      '});',
      // Re-fit now that real dimensions exist.
      'if(typeof window.__diagramFit==="function")window.__diagramFit();',
      'window.parent&&window.parent.postMessage({type:"artifact:ready",kind:"mermaid",ok:_ok},"*");'
    ].join('');
    return buildDiagramFrame({
      contentHtml: '<pre class="mermaid">' + safeBody + '</pre>',
      extraModule,
      readyKind: 'mermaid'
    });
  }

  if (kind === 'react') return buildReactPreview(code, babelCdn);
  if (kind === 'javascript') return buildJavaScriptPreview(code);
  if (kind === 'python') return buildPythonPreview(code, pyodideCdn);
  if (kind === 'csv') return buildCsvPreview(code);

  return '<pre style="padding:16px;font-family:monospace;white-space:pre-wrap;">' + esc(code) + '</pre>';
}

export default {
  parseCodeFences,
  detectArtifactsInText,
  parseArtifactMarkers,
  detectArtifactsAllModes,
  collectFromTranscript,
  buildPreviewHtml,
  defaultTitle,
  SUPPORTED_KINDS,
  KIND_MAP
};
