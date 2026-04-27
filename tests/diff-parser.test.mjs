import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUnifiedDiff,
  toSideBySide,
  fileStats,
  applyIgnoreWhitespace
} from '../renderer/lib/diff-parser.js';

const SAMPLE = `diff --git a/renderer/main.js b/renderer/main.js
index 1234abc..5678def 100644
--- a/renderer/main.js
+++ b/renderer/main.js
@@ -10,7 +10,7 @@ export function init() {
   const a = 1;
   const b = 2;
-  return a + b;
+  return a * b;
 }

 // trailing
diff --git a/src/added.js b/src/added.js
new file mode 100644
index 0000000..abcdef0
--- /dev/null
+++ b/src/added.js
@@ -0,0 +1,2 @@
+export const hello = 'world';
+
diff --git a/src/removed.js b/src/removed.js
deleted file mode 100644
index 1234567..0000000
--- a/src/removed.js
+++ /dev/null
@@ -1,2 +0,0 @@
-export const gone = 'bye';
-
`;

test('parseUnifiedDiff returns one entry per diff header', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  assert.equal(files.length, 3);
});

test('parseUnifiedDiff classifies added / deleted / modified', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  const byPath = Object.fromEntries(files.map((f) => [f.newPath === '/dev/null' ? f.oldPath : f.newPath, f.status]));
  assert.equal(files[0].status, 'modified');
  assert.equal(files[1].status, 'added');
  assert.equal(files[2].status, 'deleted');
});

test('parseUnifiedDiff tags lines with their source line numbers', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  const hunk = files[0].hunks[0];
  const del = hunk.lines.find((line) => line.kind === 'del');
  const add = hunk.lines.find((line) => line.kind === 'add');
  const ctx = hunk.lines.find((line) => line.kind === 'context');
  assert.equal(del.oldNo, 12);
  assert.equal(add.newNo, 12);
  assert.equal(ctx.oldNo, 10);
  assert.equal(ctx.newNo, 10);
});

test('parseUnifiedDiff: empty input is safe', () => {
  assert.deepEqual(parseUnifiedDiff('').files, []);
  assert.deepEqual(parseUnifiedDiff(null).files, []);
  assert.deepEqual(parseUnifiedDiff(undefined).files, []);
});

test('parseUnifiedDiff: tolerates "\\ No newline at end of file" markers', () => {
  const diff = `diff --git a/a.txt b/a.txt
index 0..1 100644
--- a/a.txt
+++ b/a.txt
@@ -1,1 +1,1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
  const { files } = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  const lines = files[0].hunks[0].lines;
  assert.ok(lines.some((line) => line.kind === 'meta'));
  const del = lines.find((line) => line.kind === 'del');
  const add = lines.find((line) => line.kind === 'add');
  assert.equal(del.text, 'old');
  assert.equal(add.text, 'new');
});

test('toSideBySide pairs del/add runs into modified rows', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  const rows = toSideBySide(files[0].hunks[0]);
  const modRow = rows.find((row) => row.kind === 'modified');
  assert.ok(modRow);
  assert.equal(modRow.left.text, '  return a + b;');
  assert.equal(modRow.right.text, '  return a * b;');
});

test('toSideBySide: pure-add file produces rows with empty left', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  const rows = toSideBySide(files[1].hunks[0]);
  assert.ok(rows.every((row) => row.left.kind === 'empty' || row.left.kind === 'context'));
  assert.ok(rows.some((row) => row.right.kind === 'add'));
});

test('fileStats counts added and removed lines', () => {
  const { files } = parseUnifiedDiff(SAMPLE);
  assert.deepEqual(fileStats(files[0]), { added: 1, removed: 1 });
  assert.deepEqual(fileStats(files[1]), { added: 2, removed: 0 });
  assert.deepEqual(fileStats(files[2]), { added: 0, removed: 2 });
});

test('applyIgnoreWhitespace collapses whitespace-only edits', () => {
  const diff = `diff --git a/a.js b/a.js
index 0..1 100644
--- a/a.js
+++ b/a.js
@@ -1,2 +1,2 @@
-foo();
+foo( );
 bar();
`;
  const { files } = parseUnifiedDiff(diff);
  const collapsed = applyIgnoreWhitespace(files[0].hunks[0]);
  assert.ok(collapsed.lines.every((line) => line.kind !== 'del' && line.kind !== 'add'));
});
