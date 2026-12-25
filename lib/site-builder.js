const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  normalizeGreek,
  semesterOrder,
  slugifyCourse,
} = require("./normalize");

function prepareOutputDir(outputDir) {
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outputDir, "images"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "data", "courses"), { recursive: true });
}

function toClientQuestion(record) {
  const searchParts = [
    record.question.plain,
    ...record.options.map((o) => o.plain),
    record.justification?.plain || "",
  ];

  return {
    id: record.id,
    uid: record.uid,
    questionHtml: record.question.html,
    options: record.options.map((o) => ({
      key: o.key,
      html: o.html,
    })),
    correctAnswers: record.correctAnswers,
    correctKeys: record.correctKeys,
    justificationHtml: record.justification ? record.justification.html : null,
    category: record.category,
    semester: record.semester,
    chapters: record.chapters,
    group: record.group,
    images: (record.images || []).filter(Boolean),
    searchText: normalizeGreek(searchParts.join(" ")),
  };
}

function buildSearchIndexText(record) {
  const parts = [
    record.question.plain,
    ...record.options.map((o) => o.plain),
  ];
  return normalizeGreek(parts.join(" "));
}

/**
 * Generates manifest.json, per-course JSON chunks, search-index.json, and
 * version-stamped static assets into outputDir.
 */
function writeSiteFiles({ questions, srcDir, assetsDir, outputDir }) {
  const coursesDir = path.join(outputDir, "data", "courses");
  fs.mkdirSync(coursesDir, { recursive: true });

  // Group questions by course name
  const courseMap = new Map();
  for (const record of questions) {
    let bucket = courseMap.get(record.category);
    if (!bucket) {
      bucket = {
        name: record.category,
        slug: slugifyCourse(record.category),
        semester: record.semester || null,
        chaptersCount: new Map(),
        groupsCount: new Map(),
        records: [],
      };
      courseMap.set(record.category, bucket);
    }

    if (!bucket.semester && record.semester) {
      bucket.semester = record.semester;
    }
    for (const ch of record.chapters || []) {
      bucket.chaptersCount.set(ch, (bucket.chaptersCount.get(ch) || 0) + 1);
    }
    if (record.group) {
      bucket.groupsCount.set(record.group, (bucket.groupsCount.get(record.group) || 0) + 1);
    }
    bucket.records.push(record);
  }

  // Sort courses numerically by semester, then Greek alphabetical
  const sortedCourses = [...courseMap.values()].sort((a, b) => {
    const semDiff = semesterOrder(a.semester) - semesterOrder(b.semester);
    if (semDiff !== 0) return semDiff;
    return a.name.localeCompare(b.name, "el");
  });

  const semestersSet = new Set();
  const manifestCourses = [];
  const searchCourseSlugs = [];
  const searchItems = [];
  const courseFilePayloads = [];

  sortedCourses.forEach((course, courseIndex) => {
    if (course.semester) semestersSet.add(course.semester);

    const chapters = [...course.chaptersCount.keys()].sort((a, b) => a.localeCompare(b, "el"));
    const groups = [...course.groupsCount.keys()].sort((a, b) => a.localeCompare(b, "el"));
    const chapterCounts = Object.fromEntries(
      chapters.map((ch) => [ch, course.chaptersCount.get(ch)])
    );
    const groupCounts = Object.fromEntries(
      groups.map((grp) => [grp, course.groupsCount.get(grp)])
    );

    manifestCourses.push({
      name: course.name,
      slug: course.slug,
      semester: course.semester,
      count: course.records.length,
      chapters,
      groups,
      chapterCounts,
      groupCounts,
    });

    searchCourseSlugs.push(course.slug);

    const clientQuestions = course.records.map((record) => {
      // Compact tuple [id, courseIndex, normalizedText] keeps search-index.json lean
      searchItems.push([record.id, courseIndex, buildSearchIndexText(record)]);
      return toClientQuestion(record);
    });

    courseFilePayloads.push({
      slug: course.slug,
      json: JSON.stringify(clientQuestions),
    });
  });

  const semesters = [...semestersSet].sort((a, b) => semesterOrder(a) - semesterOrder(b));

  // Read static assets from src/ and assets/
  const indexTemplate = fs.readFileSync(path.join(srcDir, "index.html"), "utf8");
  const cssContent = fs.readFileSync(path.join(srcDir, "style.css"), "utf8");
  const jsContent = fs.readFileSync(path.join(srcDir, "script.js"), "utf8");

  const logoPath = path.join(assetsDir, "logo.svg");
  if (!fs.existsSync(logoPath)) {
    throw new Error(`Required logo asset not found at ${logoPath}`);
  }
  const logoContent = fs.readFileSync(logoPath);

  // Compute deterministic build hash for cache busting (?v=<hash>)
  const versionHash = crypto.createHash("sha256");
  versionHash.update(indexTemplate);
  versionHash.update(cssContent);
  versionHash.update(jsContent);
  versionHash.update(logoContent);
  for (const payload of courseFilePayloads) {
    versionHash.update(payload.slug);
    versionHash.update(payload.json);
  }
  const version = versionHash.digest("hex").slice(0, 10);

  // Write per-course JSON chunks
  let maxCourseBytes = 0;
  for (const payload of courseFilePayloads) {
    const outPath = path.join(coursesDir, `${payload.slug}.json`);
    fs.writeFileSync(outPath, payload.json);
    if (payload.json.length > maxCourseBytes) {
      maxCourseBytes = Buffer.byteLength(payload.json, "utf8");
    }
  }

  // Write manifest.json
  const manifest = {
    version,
    generatedAt: new Date().toISOString(),
    totalQuestions: questions.length,
    semesters,
    courses: manifestCourses,
  };
  const manifestJson = JSON.stringify(manifest);
  fs.writeFileSync(path.join(outputDir, "data", "manifest.json"), manifestJson);

  // Write search-index.json
  const searchIndex = {
    version,
    courses: searchCourseSlugs,
    items: searchItems,
  };
  const searchIndexJson = JSON.stringify(searchIndex);
  fs.writeFileSync(path.join(outputDir, "data", "search-index.json"), searchIndexJson);

  // Write static web files with cache-busting version stamped in index.html
  const renderedHtml = indexTemplate.replaceAll("__BUILD_VERSION__", version);
  fs.writeFileSync(path.join(outputDir, "index.html"), renderedHtml);
  fs.writeFileSync(path.join(outputDir, "style.css"), cssContent);
  fs.writeFileSync(path.join(outputDir, "script.js"), jsContent);
  fs.writeFileSync(path.join(outputDir, "logo.svg"), logoContent);

  return {
    version,
    courseCount: manifestCourses.length,
    totalQuestions: questions.length,
    manifestBytes: Buffer.byteLength(manifestJson, "utf8"),
    searchIndexBytes: Buffer.byteLength(searchIndexJson, "utf8"),
    maxCourseBytes,
  };
}

module.exports = {
  prepareOutputDir,
  toClientQuestion,
  writeSiteFiles,
};
