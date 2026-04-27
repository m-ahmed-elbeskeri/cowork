// Light-touch tests for the renderer helpers that live alongside the
// workspace-review feature. We're validating pure string/set logic that
// drives the Changes tab; anything requiring the DOM is exercised via the
// higher-level diff-parser / review-batch suites.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff } from '../renderer/lib/diff-parser.js';

test('invertCollapsed-like logic: every file in diff becomes expanded by default', () => {
  const diff = `diff --git a/a.js b/a.js
index 0..1 100644
--- a/a.js
+++ b/a.js
@@ -1,1 +1,1 @@
-one
+two
diff --git a/b.js b/b.js
index 0..1 100644
--- a/b.js
+++ b/b.js
@@ -1,1 +1,1 @@
-three
+four
`;
  const { files } = parseUnifiedDiff(diff);
  // Emulate what invertCollapsed does (pure):
  const collapsed = new Set(['a.js']);
  const expanded = new Set();
  for (const f of files) {
    const key = f.newPath || f.oldPath;
    if (!collapsed.has(key)) expanded.add(key);
  }
  assert.deepEqual([...expanded], ['b.js']);
});

test('parseUnifiedDiff: renames are tagged', () => {
  const diff = `diff --git a/old.js b/new.js
similarity index 95%
rename from old.js
rename to new.js
index 0..1 100644
--- a/old.js
+++ b/new.js
@@ -1,1 +1,1 @@
-foo
+foo-renamed
`;
  const { files } = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  assert.equal(files[0].status, 'renamed');
});

test('parseUnifiedDiff: binary files are flagged without body', () => {
  const diff = `diff --git a/img.png b/img.png
index 0..1 100644
Binary files a/img.png and b/img.png differ
`;
  const { files } = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  assert.equal(files[0].isBinary, true);
});
