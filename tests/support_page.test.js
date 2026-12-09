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

test("credits footer is unframed, centered, and preserves ownership distinctions", () => {
  const support = template.slice(template.indexOf('id="page-support"'), template.indexOf('</main>'));
  assert.match(support, /class="support-credits"/);
  assert.match(support, /PStudioのサイト・権利表記/);
  assert.match(support, /CREATOR WORKS/);
  assert.match(support, /利用者が制作したゲーム、\.psコード/);
  assert.match(support, /PStudioの名称・ロゴ・エンジン本体/);
  assert.match(support, /THIRD-PARTY MATERIALS/);
  assert.match(support, /第三者ソフトウェア・素材のライセンス一覧/);
  assert.match(support, /support-credits-mark/);
  assert.match(support, /PStudio/);
  assert.match(support, /Copyright © 2026 PStudio/);
  assert.doesNotMatch(support, /support-legal-notice/);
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
  assert.match(template, /料金プラン決定済み · オンライン購入は準備中/);
  assert.match(template, /購入機能、決済事業者、返金・解約条件、利用規約および法定表示の確認が完了するまでは購入できません/);
});


test("page navigation explicitly synchronizes visibility, accessibility, and inert state", () => {
  const navigation = template.match(/function showPage\(name\)\{[\s\S]*?\n\}/);
  assert.ok(navigation, "showPage must exist");
  assert.match(navigation[0], /document\.querySelectorAll\("main > \.page"\)/);
  assert.match(navigation[0], /item\.hidden=!active/);
  assert.match(navigation[0], /item\.style\.display=active\?"block":"none"/);
  assert.match(navigation[0], /item\.setAttribute\("aria-hidden",String\(!active\)\)/);
  assert.match(navigation[0], /item\.inert=!active/);
  assert.match(navigation[0], /if\(!page\|\|!pages\.includes\(page\)\)/);
});

test("Plans and Support are independent top-level pages in the actual section tree", () => {
  const mainStart = template.indexOf("<main>");
  const mainEnd = template.indexOf("</main>", mainStart);
  assert.ok(mainStart >= 0 && mainEnd > mainStart, "main element must be present");
  const main = template.slice(mainStart, mainEnd);
  const stack = [];
  const targetPages = new Set(["page-execute", "page-plans", "page-support"]);
  const seen = new Set();
  for (const match of main.matchAll(/<\/?section\b[^>]*>/gi)) {
    const tag = match[0];
    if (tag.startsWith("</")) {
      assert.ok(stack.length > 0, "section closing tag must have a matching opening tag");
      stack.pop();
      continue;
    }
    const id = tag.match(/\bid="([^"]+)"/i)?.[1];
    if (targetPages.has(id)) {
      assert.equal(stack.length, 0, id + " must be a direct child of main");
      seen.add(id);
    }
    stack.push(id || "(anonymous section)");
  }
  assert.deepEqual([...seen].sort(), [...targetPages].sort(), "all main pages must be present");
  assert.deepEqual(stack, [], "all section elements inside main must be properly closed");
  assert.match(template, /id="menu-plans"[^>]*showPage\('plans'\)/);
  assert.match(template, /id="menu-support"[^>]*showPage\('support'\)/);
});
