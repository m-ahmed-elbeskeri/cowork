// Stripping device-status / cursor-report / DA-attributes CSI replies and
// terminal-color-query OSC sequences from history.
//
// Why: PTY apps will write things like ESC[6n ("report cursor pos") or
// OSC 11;? ("query background colour") to *poll the terminal*. The shell
// does not get to consume them — they are reflected back from the *real*
// emulator. When we replay history into a fresh xterm instance, those
// queries get sent to the new emulator, which dutifully responds back into
// the user's stdin and produces literal `^[[24;1R` characters at the next
// prompt. So we strip them before they hit the persisted history.
//
// This is a port of the t3code sanitizer with the same byte-level structure,
// translated to plain ES2020 (no Effect runtime). Keep the test suite when
// porting fixes upstream — there are off-by-ones for partial CSI / OSC
// sequences that span chunk boundaries.

const ESC = 0x1b;
const BACKSLASH = 0x5c;
const BEL = 0x07;
const C1_ST = 0x9c;
const C1_CSI = 0x9b;
const C1_OSC = 0x9d;
const C1_DCS = 0x90;
const C1_PM = 0x9e;
const C1_APC = 0x9f;
const CSI_INTRO = 0x5b; // [
const OSC_INTRO = 0x5d; // ]
const DCS_INTRO = 0x50; // P
const PM_INTRO = 0x5e;  // ^
const APC_INTRO = 0x5f; // _

function isCsiFinalByte(codePoint) {
  return codePoint >= 0x40 && codePoint <= 0x7e;
}

function shouldStripCsiSequence(body, finalByte) {
  if (finalByte === 'n') return true;
  if (finalByte === 'R' && /^[0-9;?]*$/.test(body)) return true;
  if (finalByte === 'c' && /^[>0-9;?]*$/.test(body)) return true;
  return false;
}

function shouldStripOscSequence(content) {
  return /^(10|11|12);(?:\?|rgb:)/.test(content);
}

function findStringTerminatorIndex(input, start) {
  for (let i = start; i < input.length; i += 1) {
    const cp = input.charCodeAt(i);
    if (cp === BEL || cp === C1_ST) return i + 1;
    if (cp === ESC && input.charCodeAt(i + 1) === BACKSLASH) return i + 2;
  }
  return null;
}

function isEscIntermediate(cp) { return cp >= 0x20 && cp <= 0x2f; }
function isEscFinal(cp) { return cp >= 0x30 && cp <= 0x7e; }

function findEscapeSequenceEndIndex(input, start) {
  let cursor = start;
  while (cursor < input.length && isEscIntermediate(input.charCodeAt(cursor))) cursor += 1;
  if (cursor >= input.length) return null;
  return isEscFinal(input.charCodeAt(cursor)) ? cursor + 1 : start + 1;
}

// Strip the trailing string terminator (BEL, C1 ST, or ESC + backslash) from
// an OSC/DCS content slice so shouldStripOscSequence sees a clean payload.
function stripStringTerminator(value) {
  if (
    value.length >= 2 &&
    value.charCodeAt(value.length - 2) === ESC &&
    value.charCodeAt(value.length - 1) === BACKSLASH
  ) {
    return value.slice(0, -2);
  }
  const last = value.charCodeAt(value.length - 1);
  if (last === BEL || last === C1_ST) return value.slice(0, -1);
  return value;
}

export function sanitizeChunk(pendingControlSequence, data) {
  const input = `${pendingControlSequence || ''}${data || ''}`;
  let visibleText = '';
  let index = 0;

  while (index < input.length) {
    const cp = input.charCodeAt(index);

    if (cp === ESC) {
      const next = input.charCodeAt(index + 1);
      if (Number.isNaN(next)) return { visibleText, pendingControlSequence: input.slice(index) };

      if (next === CSI_INTRO) {
        let cursor = index + 2;
        while (cursor < input.length) {
          if (isCsiFinalByte(input.charCodeAt(cursor))) {
            const seq = input.slice(index, cursor + 1);
            const body = input.slice(index + 2, cursor);
            if (!shouldStripCsiSequence(body, input[cursor] ?? '')) visibleText += seq;
            index = cursor + 1;
            break;
          }
          cursor += 1;
        }
        if (cursor >= input.length) return { visibleText, pendingControlSequence: input.slice(index) };
        continue;
      }

      // OSC, DCS, PM, APC — terminator-bounded
      if (next === OSC_INTRO || next === DCS_INTRO || next === PM_INTRO || next === APC_INTRO) {
        const term = findStringTerminatorIndex(input, index + 2);
        if (term === null) return { visibleText, pendingControlSequence: input.slice(index) };
        const seq = input.slice(index, term);
        const content = stripStringTerminator(input.slice(index + 2, term));
        if (next !== OSC_INTRO || !shouldStripOscSequence(content)) visibleText += seq;
        index = term;
        continue;
      }

      const escEnd = findEscapeSequenceEndIndex(input, index + 1);
      if (escEnd === null) return { visibleText, pendingControlSequence: input.slice(index) };
      visibleText += input.slice(index, escEnd);
      index = escEnd;
      continue;
    }

    if (cp === C1_CSI) {
      let cursor = index + 1;
      while (cursor < input.length) {
        if (isCsiFinalByte(input.charCodeAt(cursor))) {
          const seq = input.slice(index, cursor + 1);
          const body = input.slice(index + 1, cursor);
          if (!shouldStripCsiSequence(body, input[cursor] ?? '')) visibleText += seq;
          index = cursor + 1;
          break;
        }
        cursor += 1;
      }
      if (cursor >= input.length) return { visibleText, pendingControlSequence: input.slice(index) };
      continue;
    }

    if (cp === C1_OSC || cp === C1_DCS || cp === C1_PM || cp === C1_APC) {
      const term = findStringTerminatorIndex(input, index + 1);
      if (term === null) return { visibleText, pendingControlSequence: input.slice(index) };
      const seq = input.slice(index, term);
      const content = stripStringTerminator(input.slice(index + 1, term));
      if (cp !== C1_OSC || !shouldStripOscSequence(content)) visibleText += seq;
      index = term;
      continue;
    }

    visibleText += input[index] ?? '';
    index += 1;
  }

  return { visibleText, pendingControlSequence: '' };
}

export function capHistory(history, maxLines) {
  if (!history) return history;
  if (!Number.isFinite(maxLines) || maxLines <= 0) return history;
  const trailing = history.endsWith('\n');
  const lines = history.split('\n');
  if (trailing) lines.pop();
  if (lines.length <= maxLines) return history;
  const capped = lines.slice(lines.length - maxLines).join('\n');
  return trailing ? `${capped}\n` : capped;
}
