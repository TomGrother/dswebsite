/**
 * Every built page carries the shared shell once and in order, so the skip link has
 * somewhere to land and the portal can lift the header and footer from the home page.
 * Run with:  node --test orderhub/tests
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const SHELL = ['class="skip-link"', 'class="site-header"', '<main id="main"', "</main>", '<footer class="site-footer">'];

test("skip link, header, main and footer appear once each, in that order", () => {
  const pages = fs.readdirSync(path.join(root, "public")).filter((f) => f.endsWith(".html")).map((f) => "public/" + f);
  for (const file of [...pages, "templates/article.built.html"]) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    const at = SHELL.map((s) => {
      assert.strictEqual(html.split(s).length - 1, 1, `${file}: ${s}`);
      return html.indexOf(s);
    });
    assert.deepStrictEqual(at, [...at].sort((a, b) => a - b), `${file}: out of order`);
  }
});
