const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

test("app.js DOM references exist and HTML IDs are unique", () => {
  const html = read("index.html");
  const app = read("app.js");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, "duplicate HTML id");
  const refs = [...app.matchAll(/el\("([^"]+)"\)/g)].map((match) => match[1]);
  const missing = [...new Set(refs)].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], "missing DOM IDs referenced by app.js");
});

test("all offline assets exist and manifest is valid", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(root, icon.src.replace(/^\.\//, ""))), "missing icon " + icon.src);
  }
  const sw = read("sw.js");
  const match = sw.match(/const CORE_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(match, "precache asset list missing");
  for (const item of match[1].matchAll(/"([^"]+)"/g)) {
    assert.ok(fs.existsSync(path.join(root, item[1].replace(/^\.\//, ""))), "missing offline asset " + item[1]);
  }
});

test("editor includes tools, zoom, pinch and original comparison", () => {
  const html = read("index.html");
  const app = read("app.js");
  for (const id of ["zoomOutButton", "zoomInButton", "zoomFitButton", "compareButton", "photoCanvas", "maskCanvas"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
    assert.ok(app.includes('el("' + id + '")'));
  }
  for (const token of ["cleanup", "expand", "reframe"]) assert.ok(html.includes('data-tool="' + token + '"'));
  for (const token of ["function setZoom", "function gesturePointerDown", "function gesturePointerMove", "function showOriginalComparison"]) {
    assert.ok(app.includes(token), "missing interaction: " + token);
  }
});

test("no remote runtime scripts or CSS dependencies are required", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /<(script|link)[^>]+(?:src|href)=["']https?:/i);
});

test("image workload and live preview are bounded", () => {
  const app = read("app.js");
  assert.match(app, /MAX_PIXELS = 2600000/);
  assert.match(app, /MAX_CLEANUP_REGION = 520000/);
  assert.match(app, /1000 \/ Math\.max\(state\.base\.width, state\.base\.height\)/);
  assert.match(app, /state\.zoom >= 3/);
});
