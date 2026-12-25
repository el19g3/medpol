const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseSurvivalContent, parseSurvivalFiles } = require("../lib/survival-parser");

test("parseSurvivalContent recovers leaked multi-answers, ## justifications, and strips emoji-only notes", () => {
  const sample = [
    "Για τα μη στεροειδή αντιφλεγμονώδη ισχύουν όλα εκτός από:",
    "Α Αναστέλλουν τη σύνθεση προσταγλανδινών",
    "Β Η ναπροξένη αναστέλλει τη συγκόλληση μόνιμα",
    "Γ Η ναπροξένη αναστέλλει μόνο την COX-2",
    "Δ Η σελεκοξίμπη αναστέλλει μόνο την COX-1",
    "Ε Προκαλούν έλκος\tΒ Η ναπροξένη αναστέλλει τη συγκόλληση μόνιμα",
    "Γ Η ναπροξένη αναστέλλει μόνο την COX-2",
    "Δ Η σελεκοξίμπη αναστέλλει μόνο την COX-1",
    "",
    "## 🙃",
    "Ποιο αυτοαντίσωμα είναι θετικό στην αυτοάνοση ηπατίτιδα τύπου 2;",
    "Α ANA",
    "Β p-ANCA",
    "Γ ALKM1",
    "Δ Το Α και Γ",
    "Ε Όλα τα παραπάνω\tΓ ALKM1",
    "",
    "## pANCA: may be present in type 1 AIH ~AMBOSS",
    "Επόμενη ερώτηση",
    "Α Πρώτη",
    "Β Δεύτερη",
    "Γ Τρίτη",
    "Δ Τέταρτη",
    "E Πέμπτη\tE Πέμπτη",
  ].join("\n");

  const { questions, report } = parseSurvivalContent(sample, { group: "Set 3" });
  assert.equal(report.errors.length, 0);
  assert.equal(questions.length, 3);
  assert.equal(report.strippedEmojiNotes, 1);

  assert.deepEqual(questions[0].correctKeys, ["Β", "Γ", "Δ"]);
  assert.equal(questions[0].justification, null);
  assert.equal(questions[0].options[0].formatted, "Α. Αναστέλλουν τη σύνθεση προσταγλανδινών");

  assert.deepEqual(questions[1].correctKeys, ["Γ"]);
  assert.equal(questions[1].justification, "pANCA: may be present in type 1 AIH ~AMBOSS");

  // Latin E normalized to Greek Ε
  assert.equal(questions[2].options[4].key, "Ε");
  assert.equal(questions[2].options[4].formatted, "Ε. Πέμπτη");
  assert.deepEqual(questions[2].correctKeys, ["Ε"]);
});

test("parseSurvivalContent recovers wrapped back tails without polluting the next stem", () => {
  const sample = [
    "Πρώτη ερώτηση",
    "Α Η χειρουργική αντιμετώπιση είναι θεραπεία εκλογής για ασθενείς με",
    "υπερπρολακτιναιμία",
    "Β Άλλη επιλογή",
    "Γ Τρίτη επιλογή",
    "Δ Τέταρτη επιλογή",
    "Ε Πέμπτη επιλογή\tΑ Η χειρουργική αντιμετώπιση είναι θεραπεία εκλογής για ασθενείς με",
    "υπερπρολακτιναιμία",
    "Τι δεν ισχύει για την μεγαλακρία",
    "Α Επιλογή 1",
    "Β Επιλογή 2",
    "Γ Επιλογή 3",
    "Δ Επιλογή 4",
    "Ε Επιλογή 5\tΑ Επιλογή 1",
  ].join("\n");

  const { questions, report } = parseSurvivalContent(sample, { group: "Set 1" });
  assert.equal(report.errors.length, 0);
  assert.equal(report.recoveredWrappedBackTails, 1);
  assert.equal(questions.length, 2);
  assert.equal(
    questions[0].options[0].formatted,
    "Α. Η χειρουργική αντιμετώπιση είναι θεραπεία εκλογής για ασθενείς με υπερπρολακτιναιμία"
  );
  assert.equal(questions[1].stem, "Τι δεν ισχύει για την μεγαλακρία");
});

test("parseSurvivalContent repairs merged Α+β option and duplicate option keys using text-first answer resolution", () => {
  const sample = [
    "Όλα τα παρακάτω προκαλούν ταχέως εξελισσόμενη σπειραματονεφρίτιδα εκτός από ένα",
    "Α Νόσος Goodpasture β Νόσος Wegener",
    "Γ Λοίμωξη με ιό Hanta",
    "Δ Νόσος Churg-Strauss",
    "Ε Μικροσκοπική πολυαρτηρίτιδα\tΓ Λοίμωξη με ιό Hanta",
    "Νεφριτιδικό σύνδρομο προκαλείται από",
    "Α Μεμβρανώδη σπειραματονεφρίτιδα",
    "Β Σπειραματοπάθεια ελαχίστων αλλοιώσεων",
    "Γ Αμυλοείδωση",
    "Δ Εστιακή τμηματική σπειραματονεφρίτιδα",
    "Γ Κρυοσφαιριναιμία\tΓ Κρυοσφαιριναιμία",
  ].join("\n");

  const { questions, report } = parseSurvivalContent(sample, { group: "Set 3" });
  assert.equal(report.errors.length, 0);
  assert.equal(report.repairedMergedOptions.length, 1);
  assert.equal(report.repairedDuplicateKeys.length, 1);

  // Merged option split into Α and Β
  assert.deepEqual(
    questions[0].options.map((o) => o.formatted),
    [
      "Α. Νόσος Goodpasture",
      "Β. Νόσος Wegener",
      "Γ. Λοίμωξη με ιό Hanta",
      "Δ. Νόσος Churg-Strauss",
      "Ε. Μικροσκοπική πολυαρτηρίτιδα",
    ]
  );
  assert.deepEqual(questions[0].correctKeys, ["Γ"]);

  // Duplicate key Γ on 5th option repaired to Ε AND answer "Γ Κρυοσφαιριναιμία" resolved by text to Ε
  assert.equal(questions[1].options[4].formatted, "Ε. Κρυοσφαιριναιμία");
  assert.deepEqual(questions[1].correctKeys, ["Ε"]);
});

test("parseSurvivalFiles deduplicates exact duplicates across files keeping earliest Set", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "medpol-parser-test-"));
  try {
    const f1 = path.join(tmpDir, "set1.txt");
    const f2 = path.join(tmpDir, "set2.txt");
    const qBlock = [
      "Στην κοιλιακή ταχυκαρδία:",
      "Α Επιλογή 1",
      "Β Επιλογή 2",
      "Γ Επιλογή 3",
      "Δ Επιλογή 4",
      "Ε Επιλογή 5\tΒ Επιλογή 2",
    ].join("\n");
    fs.writeFileSync(f1, qBlock);
    fs.writeFileSync(f2, qBlock);

    const { questions, summary } = parseSurvivalFiles([
      { path: f1, group: "Set 1" },
      { path: f2, group: "Set 2" },
    ]);

    assert.equal(summary.totalRawRecords, 2);
    assert.equal(summary.uniqueCount, 1);
    assert.equal(summary.duplicatesSkippedCount, 1);
    assert.equal(summary.answerConflictsCount, 0);
    assert.equal(questions[0].group, "Set 1");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
