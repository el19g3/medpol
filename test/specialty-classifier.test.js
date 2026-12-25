const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SPECIALTIES,
  FALLBACK_SPECIALTY,
  classifySingleQuestion,
  classifyQuestions,
} = require("../lib/specialty-classifier");

test("classifySingleQuestion accurately classifies all 9 core Internal Medicine subspecialties", () => {
  const cases = [
    ["Ο αποκλεισμός τύπου Mobitz II στο ΗΚΓ χαρακτηρίζεται από:", "Καρδιολογία"],
    ["Σε εξιδρωματική πλευριτική συλλογή με κριτήρια Light το υγρό έχει:", "Πνευμονολογία"],
    ["Όλα τα παρακάτω ισχύουν στη σαρκοείδοση εκτός από ένα:", "Πνευμονολογία"],
    ["Στο σύνδρομο Mallory-Weiss και την κίρρωση του ήπατος ισχύουν:", "Γαστρεντερολογία & Ηπατολογία"],
    ["Το νεφρωσικό σύνδρομο χαρακτηρίζεται από πρωτεϊνουρία και:", "Νεφρολογία & Ηλεκτρολύτες"],
    ["Ποιο αποτελεί παρακλινικό εύρημα της θυρεοειδίτιδας Hashimoto;", "Ενδοκρινολογία & Μεταβολισμός"],
    ["Το πολλαπλούν μυέλωμα και η μεγαλοβλαστική αναιμία σχετίζονται με:", "Αιματολογία"],
    ["Ποιο από τα παρακάτω ισχύει σχετικά με τη λοίμωξη από HIV και το AIDS;", "Λοιμώξεις"],
    ["Τι δεν ισχύει για την γιγαντοκυτταρική αρτηρίτιδα;", "Ρευματολογία & Ανοσολογία"],
    ["Σύμφωνα με τη σταδιοποίηση TNM το καρκίνωμα πνεύμονα με μεταστάσεις:", "Ογκολογία"],
  ];

  for (const [stem, expected] of cases) {
    const res = classifySingleQuestion({ stem, options: [] });
    assert.equal(res.specialty, expected, `Expected "${stem}" -> ${expected}, got ${res.specialty}`);
    assert.ok(SPECIALTIES.includes(res.specialty));
  }
});

test("classifySingleQuestion falls back to Γενική Παθολογία & Λοιπά for non-specialty / general questions", () => {
  const res = classifySingleQuestion({
    stem: "Πόσες θερμίδες περιέχει ένα γραμμάριο πρωτεΐνης;",
    options: [{ plainText: "4 kcal" }, { plainText: "9 kcal" }],
  });
  assert.equal(res.specialty, FALLBACK_SPECIALTY);
  assert.equal(res.confidence, "low");
});

test("classifyQuestions uses cluster context tie-breaking within the same Set", () => {
  const list = [
    { group: "Set 1", stem: "Η κολπική μαρμαρυγή στο ΗΚΓ δείχνει:", options: [] },
    { group: "Set 1", stem: "Ποιο φάρμακο προτιμάται σε υπερτασική κρίση;", options: [] },
    { group: "Set 1", stem: "Επιλογή αγωγής σε συστολική πίεση >180 mmHg", options: [{ plainText: "Αγγειοδιασταλτικά" }] },
    { group: "Set 1", stem: "Στο οξύ έμφραγμα του μυοκαρδίου αυξάνει η τροπονίνη:", options: [] },
  ];

  const results = classifyQuestions(list);
  assert.equal(results[0].specialty, "Καρδιολογία");
  assert.equal(results[1].specialty, "Καρδιολογία");
  assert.equal(results[2].specialty, "Καρδιολογία");
  assert.equal(results[3].specialty, "Καρδιολογία");
});
