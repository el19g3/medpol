const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveCorrectKeys,
  transformPage,
  transformPages,
  fetchDatabasePages,
} = require("../lib/notion");

function makePage({
  id = "page-1",
  uid = 42,
  title = "Ερώτηση δοκιμής;",
  options = {},
  correct = [],
  justification = null,
  category = "Καρδιολογία",
  semester = "7o",
  chapters = [],
  group = null,
  files = [],
}) {
  const toRt = (val) => {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    return [{ plain_text: val, annotations: {} }];
  };

  return {
    id,
    properties: {
      ID: { unique_id: { number: uid } },
      "Εκφώνηση": { title: toRt(title) },
      "Επιλογή Α": { rich_text: toRt(options.A) },
      "Επιλογή Β": { rich_text: toRt(options.B) },
      "Επιλογή Γ": { rich_text: toRt(options.Γ) },
      "Επιλογή Δ": { rich_text: toRt(options.Δ) },
      "Επιλογή Ε": { rich_text: toRt(options.Ε) },
      "Επιλογή ΣΤ": { rich_text: toRt(options.ΣΤ) },
      "Σωστή απάντηση": { multi_select: correct.map((name) => ({ name })) },
      "Αιτιολόγηση": { rich_text: toRt(justification) },
      "Μάθημα": category ? { select: { name: category } } : { select: null },
      "Εξάμηνο": semester ? { select: { name: semester } } : { select: null },
      "Κεφάλαιο": { multi_select: chapters.map((name) => ({ name })) },
      "Ομαδοποίηση": group ? { select: { name: group } } : { select: null },
      "Εικόνα": { files },
    },
  };
}

test("resolveCorrectKeys matches single, multi-answer, and True/False options", () => {
  const tfOpts = [
    { key: "Α", plain: "Α. Σωστό" },
    { key: "Β", plain: "Β. Λάθος" },
  ];
  assert.deepEqual(resolveCorrectKeys(["Σωστό"], tfOpts), {
    correctKeys: ["Α"],
    unmappedAnswers: [],
  });
  assert.deepEqual(resolveCorrectKeys(["Λάθος"], tfOpts), {
    correctKeys: ["Β"],
    unmappedAnswers: [],
  });

  const multiOpts = [
    { key: "Α", plain: "Α. Πρώτη" },
    { key: "Β", plain: "Β. Δεύτερη" },
    { key: "Γ", plain: "Γ. Τρίτη" },
    { key: "Δ", plain: "Δ. Τέταρτη" },
  ];
  // Out-of-order correct answers are normalized to option order; unmapped tag tracked
  assert.deepEqual(resolveCorrectKeys(["Δ", "Λάθος", "Α"], multiOpts), {
    correctKeys: ["Α", "Δ"],
    unmappedAnswers: ["Λάθος"],
  });
});

test("transformPage handles multi-segment rich text, external + multiple images, and normalized metadata", () => {
  const page = makePage({
    id: "abc-123",
    uid: 101,
    title: [
      { plain_text: "Τι ", annotations: {} },
      { plain_text: "ΔΕΝ", annotations: { bold: true } },
      { plain_text: " ισχύει;", annotations: {} },
    ],
    options: {
      A: "Α. pO2<60 mmHg",
      B: "Β. pCO2>45 mmHg",
    },
    correct: ["Α"],
    justification: "Σελ. 10\nΔεύτερη γραμμή",
    category: null,
    semester: "8o",
    chapters: ["Αναπνευστικό"],
    group: "1∘ μέρος",
    files: [
      { type: "file", name: "img1.png", file: { url: "https://s3.example.com/a.png" } },
      { type: "external", name: "img2.jpg", external: { url: "https://cdn.example.com/b.jpg" } },
    ],
  });

  const transformed = transformPage(page);
  assert.equal(transformed.question.plain, "Τι ΔΕΝ ισχύει;");
  assert.equal(transformed.question.html, "Τι <strong>ΔΕΝ</strong> ισχύει;");
  assert.equal(transformed.options[0].html, "Α. pO2&lt;60 mmHg");
  assert.equal(transformed.justification.html, "Σελ. 10<br>Δεύτερη γραμμή");
  assert.equal(transformed.category, "Χωρίς κατηγορία");
  assert.equal(transformed.semester, "8ο");
  assert.deepEqual(transformed.correctKeys, ["Α"]);
  assert.deepEqual(transformed.chapters, ["Αναπνευστικό"]);
  assert.equal(transformed.group, "1∘ μέρος");
  assert.equal(transformed.sourceImages.length, 2);
});

test("transformPages skips invalid rows and records quality report metrics", () => {
  const pages = [
    makePage({ id: "valid-1", options: { A: "Α. 1", B: "Β. 2" }, correct: ["Α"] }),
    makePage({ id: "unanswered-1", options: { A: "Α. 1" }, correct: [] }),
    makePage({ id: "unmapped-1", options: { A: "Α. 1", B: "Β. 2" }, correct: ["Λάθος"] }),
    makePage({ id: "no-title", title: "", options: { A: "Α. 1" } }),
    makePage({ id: "no-options", title: "Χωρίς επιλογές", options: {} }),
  ];

  const { questions, qualityReport } = transformPages(pages);
  assert.equal(questions.length, 3);
  assert.equal(qualityReport.totalPages, 5);
  assert.equal(qualityReport.skippedMissingQuestion, 1);
  assert.equal(qualityReport.skippedMissingOptions, 1);
  assert.equal(qualityReport.unansweredCount, 1);
  assert.equal(qualityReport.unmappedAnswerItems.length, 1);
  assert.equal(qualityReport.unmappedAnswerItems[0].id, "unmapped-1");
});

test("fetchDatabasePages paginates and retries transient 429/503 responses", async () => {
  let calls = 0;
  const mockNotion = {
    databases: {
      async query({ start_cursor }) {
        calls++;
        if (calls === 1) {
          const err = new Error("Rate limited");
          err.status = 429;
          throw err;
        }
        if (!start_cursor) {
          return { results: [{ id: "p1" }], next_cursor: "cursor-2" };
        }
        return { results: [{ id: "p2" }], next_cursor: null };
      },
    },
  };

  const results = await fetchDatabasePages(mockNotion, "db-id", {
    maxRetries: 2,
    baseDelayMs: 1,
    sleepFn: async () => {},
  });

  assert.equal(calls, 3);
  assert.deepEqual(results, [{ id: "p1" }, { id: "p2" }]);
});
