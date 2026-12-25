const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeGreek,
  normalizeSemester,
  semesterOrder,
  slugifyCourse,
  stripOptionPrefix,
  normalizeOptionKey,
} = require("../lib/normalize");

test("normalizeGreek strips Greek accents, lowercases, and normalizes final sigma", () => {
  assert.equal(normalizeGreek("Αιμορραγία"), "αιμορραγια");
  assert.equal(normalizeGreek("αΙΜΟΡΡΑΓΙΑ"), "αιμορραγια");
  assert.equal(normalizeGreek("Πνεύμονας"), "πνευμονασ");
  assert.equal(normalizeGreek("πνευμονασ"), normalizeGreek("πνεύμονας"));
  assert.equal(normalizeGreek("  πολλά   κενά \t "), "πολλα κενα");
  assert.equal(normalizeGreek(null), "");
});

test("normalizeSemester converts Latin o/O to Greek ο and preserves numeric order", () => {
  assert.equal(normalizeSemester("7o"), "7ο");
  assert.equal(normalizeSemester("8O"), "8ο");
  assert.equal(normalizeSemester(" 10ο "), "10ο");
  assert.equal(normalizeSemester(""), null);
  assert.equal(normalizeSemester(null), null);

  const semesters = ["10ο", "4ο", "9ο", "7o", "8o", "5ο", "6ο"].map(normalizeSemester);
  semesters.sort((a, b) => semesterOrder(a) - semesterOrder(b));
  assert.deepEqual(semesters, ["4ο", "5ο", "6ο", "7ο", "8ο", "9ο", "10ο"]);
});

test("slugifyCourse generates deterministic, ASCII-safe, unique slugs", () => {
  const s1 = slugifyCourse("Παθολογία Ι");
  const s2 = slugifyCourse("Παθολογία Ι");
  const s3 = slugifyCourse("Παθολογία ΙΙ");

  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
  assert.match(s1, /^[a-z0-9-]+-[a-f0-9]{6}$/);
  assert.match(slugifyCourse("Μαιευτική - Γυναικολογία Ι"), /^[a-z0-9-]+-[a-f0-9]{6}$/);
});

test("stripOptionPrefix strips Greek and Latin option prefixes", () => {
  assert.equal(stripOptionPrefix("Α. Σωστό"), "Σωστό");
  assert.equal(stripOptionPrefix("Β) Λάθος"), "Λάθος");
  assert.equal(stripOptionPrefix("ΣΤ. Ατρησία οισοφάγου"), "Ατρησία οισοφάγου");
  assert.equal(stripOptionPrefix("Καθαρό κείμενο"), "Καθαρό κείμενο");
});

test("normalizeOptionKey maps Latin lookalikes to Greek option keys", () => {
  assert.equal(normalizeOptionKey("A"), "Α");
  assert.equal(normalizeOptionKey("b"), "Β");
  assert.equal(normalizeOptionKey("E"), "Ε");
  assert.equal(normalizeOptionKey("στ"), "ΣΤ");
  assert.equal(normalizeOptionKey("Δ"), "Δ");
});
