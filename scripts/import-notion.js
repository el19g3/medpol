const fs = require("fs");
const path = require("path");
const { Client } = require("@notionhq/client");
require("dotenv").config();

const { fetchDatabasePages, transformPages, OPTION_COLUMNS } = require("../lib/notion");
const { stripOptionPrefix } = require("../lib/normalize");
const { computeQuestionSignature, parseSurvivalFiles } = require("../lib/survival-parser");
const { classifyQuestions, SPECIALTIES } = require("../lib/specialty-classifier");

const RETRYABLE_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504]);
const DEFAULT_COURSE = "Εσωτερική Παθολογία";
const DEFAULT_CHECKPOINT = path.resolve(__dirname, "..", ".import-checkpoint.json");
const DEFAULT_DELAY_MS = 360;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv) {
  const opts = {
    inputs: [],
    course: DEFAULT_COURSE,
    semester: null,
    dryRun: false,
    limit: null,
    delayMs: DEFAULT_DELAY_MS,
    checkpoint: DEFAULT_CHECKPOINT,
    skipNotionCheck: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--skip-notion-check") {
      opts.skipNotionCheck = true;
    } else if (arg === "--input" && argv[i + 1]) {
      opts.inputs.push(...argv[++i].split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg === "--course" && argv[i + 1]) {
      opts.course = argv[++i].trim();
    } else if (arg === "--semester" && argv[i + 1]) {
      opts.semester = argv[++i].trim() || null;
    } else if (arg === "--limit" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) opts.limit = n;
    } else if (arg === "--delay-ms" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 0) opts.delayMs = n;
    } else if (arg === "--checkpoint" && argv[i + 1]) {
      opts.checkpoint = path.resolve(argv[++i]);
    } else if (!arg.startsWith("--")) {
      opts.inputs.push(arg);
    }
  }

  return opts;
}

function inferGroupLabel(filePath, index) {
  const base = path.basename(filePath);
  const m = base.match(/#(\d+)|set[_\s-]*(\d+)/i);
  const num = m ? m[1] || m[2] : String(index + 1);
  return `Set ${num}`;
}

function toRichText(text) {
  if (!text) return [];
  // Notion rich_text content has a 2000-char limit per text segment
  const segments = [];
  const str = String(text);
  for (let i = 0; i < str.length; i += 1900) {
    segments.push({ text: { content: str.slice(i, i + 1900) } });
  }
  return segments;
}

/**
 * Builds the Notion `pages.create` payload for a single parsed & classified question.
 */
function buildNotionPagePayload({ databaseId, question, specialty, course, semester }) {
  const properties = {
    Εκφώνηση: {
      title: toRichText(question.stem),
    },
    "Σωστή απάντηση": {
      multi_select: question.correctKeys.map((key) => ({ name: key })),
    },
    Μάθημα: {
      select: { name: course },
    },
    Κεφάλαιο: {
      multi_select: specialty ? [{ name: specialty }] : [],
    },
  };

  if (semester) {
    properties["Εξάμηνο"] = { select: { name: semester } };
  }

  if (question.group) {
    properties["Ομαδοποίηση"] = { select: { name: question.group } };
  }

  if (question.justification) {
    properties["Αιτιολόγηση"] = { rich_text: toRichText(question.justification) };
  }

  for (const { key, column } of OPTION_COLUMNS) {
    const opt = question.options.find((o) => o.key === key);
    if (opt) {
      properties[column] = { rich_text: toRichText(opt.formatted) };
    }
  }

  return {
    parent: { database_id: databaseId },
    properties,
  };
}

function loadCheckpoint(checkpointPath) {
  if (!fs.existsSync(checkpointPath)) {
    return { importedSignatures: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    return {
      importedSignatures: raw?.importedSignatures || {},
    };
  } catch {
    return { importedSignatures: {} };
  }
}

function saveCheckpoint(checkpointPath, state) {
  const tmpPath = `${checkpointPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  fs.renameSync(tmpPath, checkpointPath);
}

async function createPageWithRetry(notion, payload, { maxRetries = 5, baseDelayMs = 1000, sleepFn = sleep } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await notion.pages.create(payload);
    } catch (err) {
      attempt++;
      const status = err?.status;
      const isRetryable = !status || RETRYABLE_STATUSES.has(status);
      if (!isRetryable || attempt > maxRetries) {
        throw err;
      }
      const retryAfterSec = Number(err?.headers?.["retry-after"]);
      const jitter = Math.floor(Math.random() * 250);
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000 + jitter
          : baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      await sleepFn(delayMs);
    }
  }
}

async function run() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.inputs.length === 0) {
    throw new Error(
      "Usage: node scripts/import-notion.js --input file1.txt,file2.txt,file3.txt [--dry-run] [--limit N]"
    );
  }

  const fileSpecs = opts.inputs.map((filePath, idx) => ({
    path: path.resolve(filePath),
    group: inferGroupLabel(filePath, idx),
  }));

  console.log(`📂 Parsing ${fileSpecs.length} Survival Set file(s)...`);
  const { questions, summary } = parseSurvivalFiles(fileSpecs);

  if (summary.totalErrors > 0) {
    console.error("❌ Parser encountered errors:", summary.fileReports.flatMap((r) => r.errors));
    throw new Error(`Aborting import: ${summary.totalErrors} parse error(s) detected.`);
  }
  if (summary.answerConflictsCount > 0) {
    console.error("❌ Conflicting answers among duplicate records:", summary.answerConflicts);
    throw new Error(`Aborting import: ${summary.answerConflictsCount} answer conflict(s) detected.`);
  }

  console.log("🧠 Classifying Internal Medicine subspecialties (Κεφάλαιο)...");
  const classifications = classifyQuestions(questions);
  const enriched = questions.map((q, idx) => ({
    ...q,
    specialty: classifications[idx].specialty,
    confidence: classifications[idx].confidence,
  }));

  const bySpecialty = new Map(SPECIALTIES.map((s) => [s, 0]));
  const byGroup = new Map();
  for (const item of enriched) {
    bySpecialty.set(item.specialty, (bySpecialty.get(item.specialty) || 0) + 1);
    byGroup.set(item.group, (byGroup.get(item.group) || 0) + 1);
  }

  console.log("\n📊 Parse & Classification Summary:");
  console.log(`   • Raw records read:          ${summary.totalRawRecords}`);
  console.log(`   • Exact duplicates skipped:  ${summary.duplicatesSkippedCount}`);
  console.log(`   • Unique valid questions:    ${summary.uniqueCount}`);
  console.log(`   • Multi-answer questions:    ${summary.multiAnswerCount}`);
  console.log(`   • With justification notes:  ${summary.justificationCount}`);
  console.log(`   • Target course / semester:  ${opts.course} / ${opts.semester || "(none)"}`);
  console.log("   • By Ομαδοποίηση:");
  for (const [grp, cnt] of byGroup.entries()) {
    console.log(`       - ${grp}: ${cnt}`);
  }
  console.log("   • By Κεφάλαιο:");
  for (const [spec, cnt] of [...bySpecialty.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`       - ${spec}: ${cnt}`);
  }

  const apiKey = process.env.NOTION_API_KEY;
  const databaseId = process.env.NOTION_DATABASE_ID;

  let existingNotionSignatures = new Set();
  let notion = null;

  if (!opts.skipNotionCheck || !opts.dryRun) {
    if (!apiKey || !databaseId) {
      throw new Error("Missing NOTION_API_KEY or NOTION_DATABASE_ID environment variables.");
    }
    notion = new Client({ auth: apiKey });
    console.log("\n🔍 Checking existing Notion database for deduplication...");
    const pages = await fetchDatabasePages(notion, databaseId);
    const { questions: existing } = transformPages(pages);
    for (const q of existing) {
      const sig = computeQuestionSignature(
        q.question.plain,
        q.options.map((o) => stripOptionPrefix(o.plain))
      );
      existingNotionSignatures.add(sig);
    }
    console.log(
      `   • Loaded ${existing.length} existing Notion questions (${existingNotionSignatures.size} unique signatures).`
    );
  }

  const checkpoint = loadCheckpoint(opts.checkpoint);
  const pending = [];
  let skippedInNotion = 0;
  let skippedInCheckpoint = 0;

  for (const item of enriched) {
    if (existingNotionSignatures.has(item.signature)) {
      skippedInNotion++;
      continue;
    }
    if (checkpoint.importedSignatures[item.signature]) {
      skippedInCheckpoint++;
      continue;
    }
    pending.push(item);
  }

  const batch = opts.limit ? pending.slice(0, opts.limit) : pending;

  console.log("\n📦 Import Queue:");
  console.log(`   • Already present in Notion: ${skippedInNotion}`);
  console.log(`   • Already in checkpoint:     ${skippedInCheckpoint}`);
  console.log(`   • Pending total:             ${pending.length}`);
  console.log(`   • Scheduled for this run:    ${batch.length}`);

  if (opts.dryRun) {
    if (batch.length > 0) {
      const samplePayload = buildNotionPagePayload({
        databaseId: databaseId || "<DATABASE_ID>",
        question: batch[0],
        specialty: batch[0].specialty,
        course: opts.course,
        semester: opts.semester,
      });
      console.log("\n🧪 Dry-run sample Notion payload:");
      console.log(JSON.stringify(samplePayload, null, 2));
    }
    console.log("\n✅ Dry-run complete. No changes were made to Notion.");
    return;
  }

  if (batch.length === 0) {
    console.log("\n✅ Nothing to import — Notion is already up to date!");
    return;
  }

  console.log(`\n🚀 Starting live Notion import of ${batch.length} question(s)...`);
  const startedAt = Date.now();
  let created = 0;
  let failed = 0;

  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    const payload = buildNotionPagePayload({
      databaseId,
      question: item,
      specialty: item.specialty,
      course: opts.course,
      semester: opts.semester,
    });

    try {
      const page = await createPageWithRetry(notion, payload);
      created++;
      checkpoint.importedSignatures[item.signature] = {
        pageId: page.id,
        group: item.group,
        specialty: item.specialty,
        importedAt: new Date().toISOString(),
      };

      if (created % 25 === 0 || i === batch.length - 1) {
        saveCheckpoint(opts.checkpoint, checkpoint);
      }
      if (created % 50 === 0 || i === batch.length - 1) {
        const elapsedSec = (Date.now() - startedAt) / 1000;
        const rate = created / Math.max(elapsedSec, 0.1);
        const remaining = batch.length - (i + 1);
        const etaMin = (remaining / Math.max(rate, 0.1) / 60).toFixed(1);
        console.log(
          `   [${i + 1}/${batch.length}] Created ${created} | Failed ${failed} | ${rate.toFixed(2)} req/s | ETA ~${etaMin} min`
        );
      }
    } catch (err) {
      failed++;
      console.error(
        `   ❌ Failed [${item.group}:L${item.sourceLine}] "${item.stem.slice(0, 60)}": ${err?.message || err}`
      );
      saveCheckpoint(opts.checkpoint, checkpoint);
    }

    if (i < batch.length - 1 && opts.delayMs > 0) {
      await sleep(opts.delayMs);
    }
  }

  saveCheckpoint(opts.checkpoint, checkpoint);
  console.log(`\n✅ Import finished! Created: ${created}, Failed: ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error("❌ Import script failed:", err?.stack || err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  parseCliArgs,
  inferGroupLabel,
  buildNotionPagePayload,
  createPageWithRetry,
};
