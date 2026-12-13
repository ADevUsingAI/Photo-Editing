const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

test("every app.js DOM id exists exactly once in index.html", () => {
  const html = read("index.html");
  const app = read("app.js");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, "duplicate HTML ids found");
  const referenced = [...app.matchAll(/el\("([^"]+)"\)/g)].map((match) => match[1]);
  const missing = [...new Set(referenced)].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], "missing DOM ids");
});

test("manifest icons and all precached assets exist", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(root, icon.src.replace(/^\.\//, ""))), "missing icon " + icon.src);
  }
  const sw = read("sw.js");
  const match = sw.match(/const CORE_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(match, "service-worker cache list missing");
  for (const assetMatch of match[1].matchAll(/"([^"]+)"/g)) {
    const asset = assetMatch[1].replace(/^\.\//, "");
    assert.ok(fs.existsSync(path.join(root, asset)), "missing offline asset " + asset);
  }
});

test("all three editing engines are present and local-only", () => {
  const html = read("index.html");
  const app = read("app.js");
  assert.match(app, /async function cleanupImage/);
  assert.match(app, /function expandImage/);
  assert.match(app, /function createReframePreview/);
  assert.doesNotMatch(html, /<(script|link)[^>]+(?:src|href)=["']https?:/i);
});

test("bounded image workload and history limits are enabled", () => {
  const app = read("app.js");
  assert.match(app, /MAX_PIXELS = 2600000/);
  assert.match(app, /MAX_CLEANUP_REGION = 520000/);
  assert.match(app, /undoStack.length > 3/);
});
