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

test("rights notice separates creator work, PStudio materials, and third-party licenses", () => {
  const support = template.slice(template.indexOf('id="page-support"'), template.indexOf('</main>'));
  assert.match(support, /© 2026 PStudio/);
  assert.match(support, /利用者自身が制作したゲーム、\.psコード/);
  assert.match(support, /公開・配布・販売を不必要に制限しない/);
  assert.match(support, /PStudioのエンジンコード、名称、ロゴ/);
  assert.match(support, /第三者のソフトウェア・素材/);
  assert.match(support, /包括的な再配布・改変ライセンスは公開していません/);
  assert.match(support, /ライセンス一覧・正式な利用条件は整備中/);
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
