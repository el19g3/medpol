const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { prepareOutputDir, writeSiteFiles } = require("../lib/site-builder");

test("prepareOutputDir wipes stale files and writeSiteFiles generates split JSON + versioned HTML", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "medpol-dist-test-"));
  const repoRoot = path.resolve(__dirname, "..");

  try {
    // Plant stale file to verify cleanup
    fs.writeFileSync(path.join(tmpOut, "stale-old-file.txt"), "stale");

    prepareOutputDir(tmpOut);
    assert.equal(fs.existsSync(path.join(tmpOut, "stale-old-file.txt")), false);

    const questions = [
      {
        id: "id-1",
        uid: 1,
        question: { plain: "Ερώτηση 10ου;", html: "Ερώτηση 10ου;" },
        options: [
          { key: "Α", plain: "Α. Πρώτη", html: "Α. Πρώτη" },
          { key: "Β", plain: "Β. Δεύτερη", html: "Β. Δεύτερη" },
        ],
        correctAnswers: ["Α"],
        correctKeys: ["Α"],
        justification: { plain: "Αιτιολογία", html: "Αιτιολογία" },
        category: "Παιδοχειρουργική",
        semester: "10ο",
        chapters: ["Κεφ 1"],
        group: "1∘ μέρος",
        images: ["images/id-1.png"],
      },
      {
        id: "id-2",
        uid: 2,
        question: { plain: "Ερώτηση 4ου pO2<60;", html: "Ερώτηση 4ου pO2&lt;60;" },
        options: [
          { key: "Α", plain: "Α. Σωστό", html: "Α. Σωστό" },
          { key: "Β", plain: "Β. Λάθος", html: "Β. Λάθος" },
        ],
        correctAnswers: ["Σωστό"],
        correctKeys: ["Α"],
        justification: null,
        category: "Φυσιολογία ΙΙ",
        semester: "4ο",
        chapters: [],
        group: null,
        images: [],
      },
    ];

    const stats = writeSiteFiles({
      questions,
      srcDir: path.join(repoRoot, "src"),
      assetsDir: path.join(repoRoot, "assets"),
      outputDir: tmpOut,
    });

    assert.match(stats.version, /^[a-f0-9]{10}$/);
    assert.equal(stats.courseCount, 2);
    assert.equal(stats.totalQuestions, 2);

    // Check version-stamped index.html
    const html = fs.readFileSync(path.join(tmpOut, "index.html"), "utf8");
    assert.ok(html.includes(`style.css?v=${stats.version}`));
    assert.ok(html.includes(`script.js?v=${stats.version}`));
    assert.equal(html.includes("__BUILD_VERSION__"), false);
    // Strict opt-in GA: no static googletagmanager script tag in HTML
    assert.equal(html.includes("googletagmanager.com"), false);

    // Check manifest.json sorting (4ο before 10ο)
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpOut, "data", "manifest.json"), "utf8"));
    assert.equal(manifest.version, stats.version);
    assert.deepEqual(manifest.semesters, ["4ο", "10ο"]);
    assert.equal(manifest.courses[0].name, "Φυσιολογία ΙΙ");
    assert.equal(manifest.courses[1].name, "Παιδοχειρουργική");
    assert.deepEqual(manifest.courses[1].chapters, ["Κεφ 1"]);
    assert.deepEqual(manifest.courses[1].groups, ["1∘ μέρος"]);
    assert.deepEqual(manifest.courses[1].chapterCounts, { "Κεφ 1": 1 });
    assert.deepEqual(manifest.courses[1].groupCounts, { "1∘ μέρος": 1 });

    // Check per-course JSON & compact tuple search-index.json
    const searchIndex = JSON.parse(
      fs.readFileSync(path.join(tmpOut, "data", "search-index.json"), "utf8")
    );
    assert.equal(searchIndex.items.length, 2);
    assert.equal(searchIndex.courses.length, 2);
    assert.ok(Array.isArray(searchIndex.items[0]));
    assert.equal(searchIndex.items[0].length, 3);
    assert.equal(searchIndex.items[0][0], "id-2");
    assert.equal(searchIndex.items[0][1], 0);
    assert.ok(searchIndex.items[0][2].includes("ερωτηση 4ου"));

    const firstCourseSlug = manifest.courses[0].slug;
    const courseData = JSON.parse(
      fs.readFileSync(path.join(tmpOut, "data", "courses", `${firstCourseSlug}.json`), "utf8")
    );
    assert.equal(courseData.length, 1);
    assert.equal(courseData[0].questionHtml, "Ερώτηση 4ου pO2&lt;60;");
    assert.ok(courseData[0].searchText.includes("ερωτηση 4ου"));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
