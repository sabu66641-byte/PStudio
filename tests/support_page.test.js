const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const template = fs.readFileSync(
  path.join(__dirname, "..", "templates", "index.html"),
  "utf8"
);

test("support page is reachable from desktop and mobile navigation", () => {
  assert.match(template, /id="menu-support"[^>]*showPage\('support'\)/);
  assert.match(template, /showPage\('support'\)[^>]*>Support</);
  assert.match(template, /id="page-support"/);
});

test("support details use the supplied contact channels", () => {
  assert.match(template, /PStudio\.support\.jp@gmail\.com/);
  assert.match(template, /mailto:PStudio\.support\.jp@gmail\.com/);
  assert.match(template, /@b5yw/);
});

test("contact form validates locally and prepares a mail draft without posting user input to PStudio", () => {
  assert.match(template, /id="support-contact-form"/);
  assert.match(template, /type="email"[^>]*required/);
  assert.match(template, /maxlength="5000"/);
  assert.match(template, /new FormData\(form\)/);
  assert.match(template, /encodeURIComponent\(subject\)/);
  assert.match(template, /mailto:PStudio\.support\.jp@gmail\.com\?subject=/);
  assert.doesNotMatch(template, /action="\/contact"[^>]*method="post"/i);
});

test("rights notice distinguishes PStudio originals from third-party licenses", () => {
  assert.match(template, /© 2026 PStudio/);
  assert.match(template, /第三者のライブラリ、フォント、モデル、音声、サンプル素材/);
  assert.match(template, /包括的な利用許諾/);
  assert.match(template, /現時点でこのサイトから有料プランを購入することはできません/);
});


test("public plans page publishes the agreed monthly and annual prices transparently", () => {
  assert.match(template, /id="page-plans"/);
  assert.match(template, /id="menu-plans"[^>]*showPage\('plans'\)/);
  assert.match(template, /showPage\('plans'\)[^>]*>Plans</);
  for (const price of [
    "¥0", "¥1,000", "¥12,000", "¥1,500", "¥14,400",
    "¥300", "¥3,600", "20% OFF"
  ]) assert.ok(template.includes(price), price);
  assert.match(template, /年払い割引なし/);
  assert.match(template, /価格設計は決定済み/);
  assert.match(template, /このサイトから有料プランを購入することはできません/);
});
