const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const template = fs.readFileSync(path.join(root, "templates", "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.py"), "utf8");
const styles = (template.match(/<style id="support-page-styles">([\s\S]*?)<\/style>/) || [])[1] || "";

test("Plans has a dedicated header button beside the project backup control", () => {
  const backup = template.indexOf('class="project-backup-wrap"');
  const plan = template.indexOf('id="header-plan-button"');
  const importInput = template.indexOf('id="pstudio-import-input"');
  assert.ok(backup >= 0 && plan > backup && importInput > plan);
  assert.match(template, /id="header-plan-button" onclick="showPage\('plans'\)">Plan</);
  assert.match(template, /PSTUDIO_PAGE_PATHS[\s\S]*plans:"\/plans"/);
  assert.match(app, /@app\.route\("\/plans"\)/);
});

test("support is a plain contact page without Discord, cards or form UI", () => {
  const support = template.slice(template.indexOf('id="page-support"'), template.indexOf('id="page-privacy"'));
  assert.match(support, /お問い合わせ/);
  assert.match(support, /メールでのお問い合わせ/);
  assert.match(support, /mailto:PStudio\.support\.jp@gmail\.com/);
  assert.doesNotMatch(support, /Discord|@b5yw|support-contact-form|support-channel|support-status/);
  assert.match(support, /class="support-credits"/);
});

test("credits footer uses the requested order, monochrome typography and original PStudio mark", () => {
  const support = template.slice(template.indexOf('id="page-support"'), template.indexOf('id="page-privacy"'));
  const navStart = support.indexOf('<nav class="support-credits-links"');
  const navEnd = support.indexOf("</nav>", navStart);
  assert.ok(navStart >= 0 && navEnd > navStart, "credits navigation must exist");
  const footerNav = support.slice(navStart, navEnd);
  const labels = [
    "プライバシーポリシー", "利用規約", "資金決済法に基づく表示",
    "特定商取引法に基づく表示", "運営者情報", "お問い合わせ", "カスタマーサポート"
  ];
  let last = -1;
  for (const label of labels) {
    const pos = footerNav.indexOf(label);
    assert.ok(pos > last, label + " must follow the previous footer item");
    last = pos;
  }
  assert.doesNotMatch(support, /support-credits-mark/);
  assert.match(support, /support-credits-word">PStudio</);
  assert.match(support, /Copyright © 2026 PStudio/);
  assert.doesNotMatch(support, /#b7a477|#b99e67|border-top|:before|Discord|@b5yw/);
  assert.equal((template.match(/viewBox="0 0 48 48"/g) || []).length, 1, "only the original header cube mark remains");
});

test("legal pages have their own content, URLs, and browser history navigation", () => {
  const pages = [
    ["page-privacy", "プライバシーポリシー", "通信に関する情報"],
    ["page-terms", "利用規約", "利用者の作品と権利"],
    ["page-payment", "資金決済法に基づく表示", "チャージ残高"],
    ["page-commerce", "特定商取引法に基づく表示", "現在、PStudioでは有料プラン"],
    ["page-company", "運営者情報", "公式サイト"]
  ];
  for (const [id, title, text] of pages) {
    const start = template.indexOf('id="' + id + '"');
    assert.ok(start >= 0, id + " missing");
    const end = template.indexOf("</section>", start);
    const page = template.slice(start, end);
    assert.ok(page.includes(title), title + " title missing");
    assert.ok(page.includes(text), text + " content missing");
  }
  for (const pathName of ["/privacy-policy", "/terms", "/payment-services-act", "/specified-commercial-transactions-act", "/operator-info", "/support", "/plans"]) {
    assert.ok(app.includes('@app.route("' + pathName + '")'), pathName + " must be directly addressable");
  }
  assert.match(template, /history\.pushState/);
  assert.match(template, /window\.addEventListener\("popstate"/);
  assert.match(template, /PSTUDIO_PATH_PAGES\[window\.location\.pathname\]/);
});

test("all interactive dropdown arrows use the shared vector chevron and no stray text arrows remain", () => {
  assert.match(template, /class="ui-chevron"/);
  assert.match(template, /class="ui-flow-arrow"/);
  assert.match(template, /<button class="mobile-menu"[^>]*aria-label="メニュー"[^>]*>メニュー<\/button>/);
  assert.doesNotMatch(template, /<button class="mobile-menu"[^>]*><svg/);
  assert.doesNotMatch(template, /[→←↔↗↘⇢⇠⇨⇦⟶⟵➔➜➝➞➟➤⌄⌃▾▴▼▲›‹❯❮]/u);
});

test("Plans and all public information pages are independent top-level pages", () => {
  const mainStart = template.indexOf("<main>");
  const mainEnd = template.indexOf("</main>", mainStart);
  assert.ok(mainStart >= 0 && mainEnd > mainStart, "main element must be present");
  const main = template.slice(mainStart, mainEnd);
  const stack = [];
  const targetPages = new Set([
    "page-execute", "page-plans", "page-support", "page-privacy",
    "page-terms", "page-payment", "page-commerce", "page-company"
  ]);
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
  assert.deepEqual([...seen].sort(), [...targetPages].sort(), "all public pages must be present");
  assert.deepEqual(stack, [], "all section elements inside main must be properly closed");
});


test("Support and legal pages retain the original dark background with white readable text", () => {
  const styles = template.match(/<style id="support-page-styles">[\s\S]*?<\/style>/)?.[0] || "";
  assert.match(styles, /#page-support\{[^}]*background:var\(--bg\);color:var\(--text\)/);
  assert.match(styles, /\.legal-page\{[^}]*background:var\(--bg\);color:var\(--text\)/);
  assert.match(styles, /#page-support \.page-title[^}]*color:#f4f6f8/);
  assert.match(styles, /#page-support .page-description[^}]*,\.legal-page p,\.legal-page li\{color:#c4cbd4!important/);
  assert.match(styles, /#page-support,\.legal-page\{background:var\(--bg\)!important/);
  assert.match(styles, /\.support-credits\{background:var\(--bg\)!important/);
  assert.match(styles, /\.support-credits-mark\{display:none!important\}/);
});

test("mobile menu is a labeled text button and Plan remains reachable in header and menu", () => {
  const header = template.slice(template.indexOf('<header class="app-header"'), template.indexOf("</header>"));
  const mobile = template.slice(template.indexOf('id="mobile-nav"'), template.indexOf("</div>", template.indexOf('id="mobile-nav"')));
  assert.match(header, /id="header-plan-button" onclick="showPage\('plans'\)">Plan/);
  assert.match(header, /aria-label="メニュー"[^>]*>メニュー<\/button>/);
  assert.match(styles, /\.mobile-menu\{display:none;min-width:62px/);
  assert.match(styles, /\.header-plan-button\{padding:0 13px;border:1px solid/);
  assert.ok(header.indexOf('project-backup-wrap') < header.indexOf('header-plan-button'));
  assert.match(mobile, /showPage\('plans'\)[^>]*>Plan<\/button>/);
});


test("Pro and Ultra publish concrete planned feature lists without implying availability", () => {
  const plans = template.slice(template.indexOf('id="page-plans"'), template.indexOf('id="page-support"'));
  const proStart = plans.indexOf('<div class="pricing-name">Pro</div>');
  const ultraStart = plans.indexOf('<div class="pricing-name">Ultra</div>');
  const creatorStart = plans.indexOf('<div class="pricing-name">Creator Support</div>');
  const pro = plans.slice(proStart, ultraStart);
  const ultra = plans.slice(ultraStart, creatorStart);
  for (const feature of ["5GB", "プロジェクト同期", "バックアップ", "優先キュー", "ロゴを非表示"]) {
    assert.ok(pro.includes(feature), "Pro must list " + feature);
  }
  for (const feature of ["30GB", "バックアップ保持期間", "最上位優先キュー", "シェーダーパック", "テンプレート", "ベータアクセス", "ロードマップ", "サポータークレジット"]) {
    assert.ok(ultra.includes(feature), "Ultra must list " + feature);
  }
  assert.match(pro, /提供予定・現在は利用できません/);
  assert.match(ultra, /提供予定・現在は利用できません/);
});

test("one-time support is a separate compact section, not a fifth pricing-grid card", () => {
  const plans = template.slice(template.indexOf('id="page-plans"'), template.indexOf('id="page-support"'));
  const gridStart = plans.indexOf('<div class="pricing-grid">');
  const donationStart = plans.indexOf('<div class="pricing-donation-section">');
  assert.ok(gridStart >= 0 && donationStart > gridStart);
  const grid = plans.slice(gridStart, donationStart);
  assert.equal((grid.match(/class="about-box pricing-card/g) || []).length, 4);
  assert.doesNotMatch(grid, /pricing-donation/);
  assert.match(plans, /class="pricing-donation-section"/);
  assert.match(plans, /data-pricing-key="donationTitle"/);
  assert.match(plans, /data-pricing-donation-range/);
  assert.match(plans, /¥100〜¥10,000/);
  assert.match(plans, /data-pricing-key="donationSeparationNote"/);
  assert.match(plans, /data-pricing-key="donationPaymentState"/);
  assert.match(plans, /id="pricing-donation-amount"/);
  assert.match(plans, /単発支援/);
  assert.match(plans, /継続課金は発生せず/);
});

test("pricing selectors use the Backup and language picker chevron geometry", () => {
  const backup = template.match(/class="[^"]*\bproject-backup-trigger\b[^"]*"[\s\S]{0,300}?<svg class="ui-chevron"[\s\S]{0,160}?<\/svg>/);
  const language = template.match(/class="language-picker-trigger"[\s\S]{0,300}?<svg class="ui-chevron"[\s\S]{0,160}?<\/svg>/);
  const donation = template.match(/class="pricing-donation-select-wrap"[\s\S]{0,300}?<svg class="ui-chevron"[\s\S]{0,160}?<\/svg>/);
  assert.ok(backup && language && donation, "all three controls must use the shared UI chevron");
  const path = /<path d="([^"]+)"/;
  assert.equal(backup[0].match(path)?.[1], language[0].match(path)?.[1]);
  assert.equal(backup[0].match(path)?.[1], donation[0].match(path)?.[1]);
  assert.match(template, /select:not\(\[multiple\]\)[^}]*background-image:url/);
});

test("native select controls share the global keyboard-visible focus treatment", () => {
  const baseStyle = template.match(/<style>([\\s\\S]*?)<\\/style>/)?.[1] || "";
  assert.match(baseStyle, /button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible/);
  assert.match(baseStyle, /outline:2px solid #f4f4f5;outline-offset:2px/);
});
