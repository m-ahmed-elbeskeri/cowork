// Lightweight pre-save validation for .docx zips. Catches the corruption
// modes a misbehaving operation could produce — missing parts, missing
// content-type overrides, missing root rels — before we hand the buffer to
// the workspace writer.
//
// Returns { errors, warnings }. The driver throws if `errors.length > 0`;
// warnings are logged but allowed.

import { findFirst, findAll, getAttr, localNameOf } from './xml-utils.js';

const REQUIRED_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'word/document.xml'
];

const DOC_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

export function validateDocxZip(zip) {
  const errors = [];
  const warnings = [];

  for (const part of REQUIRED_PARTS) {
    if (!zip.hasPart(part)) errors.push(`Missing required part: ${part}`);
  }
  if (errors.length > 0) return { errors, warnings };

  // Content-types must Override word/document.xml as the main document.
  let ct;
  try { ct = zip.getXmlDom('[Content_Types].xml'); }
  catch (e) { errors.push(`[Content_Types].xml is malformed: ${e.message}`); return { errors, warnings }; }

  const overrides = findAll(ct.documentElement, 'Override');
  const docOverride = overrides.find((o) => getAttr(o, 'PartName') === '/word/document.xml');
  if (!docOverride) errors.push('[Content_Types].xml missing Override for /word/document.xml');
  else if (getAttr(docOverride, 'ContentType') !== DOC_CT) {
    errors.push(`/word/document.xml has unexpected ContentType: ${getAttr(docOverride, 'ContentType')}`);
  }

  // Root rels must point at word/document.xml.
  let rootRels;
  try { rootRels = zip.getXmlDom('_rels/.rels'); }
  catch (e) { errors.push(`_rels/.rels is malformed: ${e.message}`); return { errors, warnings }; }
  const rootEntries = findAll(rootRels.documentElement, 'Relationship');
  const documentRel = rootEntries.find((r) => /officeDocument/.test(getAttr(r, 'Type') || ''));
  if (!documentRel) errors.push('_rels/.rels has no officeDocument relationship');
  else {
    const target = getAttr(documentRel, 'Target') || '';
    if (!target.endsWith('document.xml')) {
      warnings.push(`_rels/.rels Target "${target}" does not end with document.xml`);
    }
  }

  // word/document.xml must have a <w:body>.
  let docDom;
  try { docDom = zip.getXmlDom('word/document.xml'); }
  catch (e) { errors.push(`word/document.xml is malformed: ${e.message}`); return { errors, warnings }; }

  const body = findFirst(docDom.documentElement, 'body');
  if (!body) {
    errors.push('word/document.xml has no <w:body>');
    return { errors, warnings };
  }

  // Body must contain at least one <w:p>.
  let pCount = 0;
  const kids = body.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    if (localNameOf(k) === 'p') pCount++;
  }
  if (pCount === 0) errors.push('word/document.xml <w:body> has zero paragraphs');

  return { errors, warnings };
}
