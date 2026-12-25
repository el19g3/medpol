const test = require("node:test");
const assert = require("node:assert/strict");

const { escapeHtml, isSafeHttpUrl, extractRichText } = require("../lib/rich-text");

test("escapeHtml escapes special HTML characters including medical inequalities", () => {
  const medical = "Δ. Παρουσία pO2<60 mmHg και pCO2>45 mmHg στο αρτηριακό αίμα";
  assert.equal(
    escapeHtml(medical),
    "Δ. Παρουσία pO2&lt;60 mmHg και pCO2&gt;45 mmHg στο αρτηριακό αίμα"
  );
  assert.equal(
    escapeHtml(`<script>alert("xss")</script>`),
    "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"
  );
});

test("isSafeHttpUrl accepts http(s) URLs and rejects javascript:/data: schemes", () => {
  assert.equal(isSafeHttpUrl("https://example.com/article?a=1&b=2"), true);
  assert.equal(isSafeHttpUrl("http://pubmed.ncbi.nlm.nih.gov/12345"), true);
  assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHttpUrl("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeHttpUrl("not a url"), false);
});

test("extractRichText concatenates all Notion segments without truncation", () => {
  const segments = [
    { plain_text: "Πρώτο μέρος ", annotations: {} },
    { plain_text: "ΔΕΝ", annotations: { bold: true, underline: true } },
    { plain_text: " ισχύει για pO2<60 και pCO2>45\nΔεύτερη γραμμή", annotations: { italic: true } },
  ];

  const result = extractRichText(segments);
  assert.ok(result);
  assert.equal(result.plain, "Πρώτο μέρος ΔΕΝ ισχύει για pO2<60 και pCO2>45\nΔεύτερη γραμμή");
  assert.equal(
    result.html,
    "Πρώτο μέρος <u><strong>ΔΕΝ</strong></u><em> ισχύει για pO2&lt;60 και pCO2&gt;45<br>Δεύτερη γραμμή</em>"
  );
});

test("extractRichText renders safe links and strips unsafe hrefs while escaping text", () => {
  const segments = [
    {
      plain_text: "Πηγή <1>",
      href: "https://example.org/ref?x=1&y=2",
      annotations: {},
    },
    { plain_text: " ", annotations: {} },
    {
      plain_text: "<img src=x onerror=alert(1)>",
      href: "javascript:alert(1)",
      annotations: {},
    },
  ];

  const result = extractRichText(segments);
  assert.equal(
    result.html,
    '<a href="https://example.org/ref?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">Πηγή &lt;1&gt;</a> &lt;img src=x onerror=alert(1)&gt;'
  );
});

test("extractRichText returns null for empty or whitespace-only arrays", () => {
  assert.equal(extractRichText([]), null);
  assert.equal(extractRichText(null), null);
  assert.equal(extractRichText([{ plain_text: "   \n  ", annotations: {} }]), null);
});
