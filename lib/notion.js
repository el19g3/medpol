const {
  normalizeGreek,
  normalizeSemester,
  stripOptionPrefix,
  normalizeOptionKey,
} = require("./normalize");
const { extractRichText } = require("./rich-text");

const DEFAULT_CATEGORY = "Χωρίς κατηγορία";

const OPTION_COLUMNS = [
  { key: "Α", column: "Επιλογή Α" },
  { key: "Β", column: "Επιλογή Β" },
  { key: "Γ", column: "Επιλογή Γ" },
  { key: "Δ", column: "Επιλογή Δ" },
  { key: "Ε", column: "Επιλογή Ε" },
  { key: "ΣΤ", column: "Επιλογή ΣΤ" },
];

const RETRYABLE_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves Notion's "Σωστή απάντηση" tags to option keys ("Α".."ΣΤ").
 * Handles direct letter matches ("Α", "Β", "ΣΤ") and True/False text matches
 * ("Σωστό" -> "Α. Σωστό", "Λάθος" -> "Β. Λάθος").
 */
function resolveCorrectKeys(correctAnswers, options) {
  const matchedKeys = new Set();
  const unmappedAnswers = [];

  for (const rawAnswer of correctAnswers) {
    if (typeof rawAnswer !== "string" || !rawAnswer.trim()) continue;

    const normalizedKey = normalizeOptionKey(rawAnswer);
    const keyMatch = options.find((opt) => opt.key === normalizedKey);
    if (keyMatch) {
      matchedKeys.add(keyMatch.key);
      continue;
    }

    const normalizedAnswerText = normalizeGreek(rawAnswer);
    const textMatch = options.find((opt) => {
      const stripped = normalizeGreek(stripOptionPrefix(opt.plain));
      const full = normalizeGreek(opt.plain);
      return stripped === normalizedAnswerText || full === normalizedAnswerText;
    });

    if (textMatch) {
      matchedKeys.add(textMatch.key);
    } else {
      unmappedAnswers.push(rawAnswer);
    }
  }

  // Preserve natural option order
  const orderedKeys = options
    .map((opt) => opt.key)
    .filter((key) => matchedKeys.has(key));

  return {
    correctKeys: orderedKeys,
    unmappedAnswers,
  };
}

/**
 * Extracts all attached image URLs (both Notion-hosted files and external URLs).
 */
function extractSourceImages(filesProp) {
  const files = filesProp?.files;
  if (!Array.isArray(files) || files.length === 0) return [];

  const images = [];
  for (const item of files) {
    if (item?.type === "file" && item.file?.url) {
      images.push({ url: item.file.url, name: item.name || "" });
    } else if (item?.type === "external" && item.external?.url) {
      images.push({ url: item.external.url, name: item.name || "" });
    }
  }
  return images;
}

/**
 * Transforms a single Notion page into a structured internal question record.
 */
function transformPage(page) {
  const props = page?.properties || {};
  const question = extractRichText(props["Εκφώνηση"]?.title);

  const options = [];
  for (const { key, column } of OPTION_COLUMNS) {
    const extracted = extractRichText(props[column]?.rich_text);
    if (extracted) {
      options.push({
        key,
        plain: extracted.plain,
        html: extracted.html,
      });
    }
  }

  const justification = extractRichText(props["Αιτιολόγηση"]?.rich_text);
  const correctAnswers = (props["Σωστή απάντηση"]?.multi_select || [])
    .map((opt) => (typeof opt?.name === "string" ? opt.name.trim() : ""))
    .filter(Boolean);

  const { correctKeys, unmappedAnswers } = resolveCorrectKeys(correctAnswers, options);

  const category = props["Μάθημα"]?.select?.name?.trim() || DEFAULT_CATEGORY;
  const semester = normalizeSemester(props["Εξάμηνο"]?.select?.name);
  const chapters = (props["Κεφάλαιο"]?.multi_select || [])
    .map((opt) => (typeof opt?.name === "string" ? opt.name.trim() : ""))
    .filter(Boolean);
  const group = props["Ομαδοποίηση"]?.select?.name?.trim() || null;
  const uid = props["ID"]?.unique_id?.number ?? null;
  const sourceImages = extractSourceImages(props["Εικόνα"]);

  return {
    id: page.id,
    uid,
    question,
    options,
    correctAnswers,
    correctKeys,
    unmappedAnswers,
    justification,
    category,
    semester,
    chapters,
    group,
    sourceImages,
    images: [],
  };
}

/**
 * Transforms all Notion pages, filtering incomplete records and building a data quality report.
 */
function transformPages(pages) {
  const questions = [];
  const qualityReport = {
    totalPages: pages.length,
    validQuestions: 0,
    skippedMissingQuestion: 0,
    skippedMissingOptions: 0,
    unansweredCount: 0,
    unmappedAnswerItems: [],
    totalSourceImages: 0,
  };

  for (const page of pages) {
    const record = transformPage(page);

    if (!record.question) {
      qualityReport.skippedMissingQuestion++;
      continue;
    }
    if (record.options.length === 0) {
      qualityReport.skippedMissingOptions++;
      continue;
    }

    if (record.correctAnswers.length === 0) {
      qualityReport.unansweredCount++;
    }
    if (record.unmappedAnswers.length > 0) {
      qualityReport.unmappedAnswerItems.push({
        id: record.id,
        uid: record.uid,
        category: record.category,
        unmapped: record.unmappedAnswers,
      });
    }

    qualityReport.totalSourceImages += record.sourceImages.length;
    questions.push(record);
  }

  qualityReport.validQuestions = questions.length;
  return { questions, qualityReport };
}

/**
 * Paginates through a Notion database with retry + exponential backoff on transient failures.
 */
async function fetchDatabasePages(notionClient, databaseId, options = {}) {
  const maxRetries = options.maxRetries ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const sleepFn = options.sleepFn ?? sleep;
  const onPage = typeof options.onPage === "function" ? options.onPage : null;

  const pages = [];
  let cursor = undefined;
  let pageNum = 0;

  while (true) {
    let response;
    let attempt = 0;

    while (true) {
      try {
        response = await notionClient.databases.query({
          database_id: databaseId,
          start_cursor: cursor,
          page_size: 100,
        });
        break;
      } catch (err) {
        attempt++;
        const status = err?.status;
        const isRetryable = !status || RETRYABLE_STATUSES.has(status);
        if (!isRetryable || attempt > maxRetries) {
          throw err;
        }
        const retryAfterSec = Number(err?.headers?.["retry-after"]);
        const jitter = baseDelayMs >= 50 ? Math.floor(Math.random() * 200) : 0;
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? retryAfterSec * 1000 + jitter
            : baseDelayMs * Math.pow(2, attempt - 1) + jitter;
        await sleepFn(delayMs);
      }
    }

    pages.push(...response.results);
    pageNum++;
    if (onPage) {
      onPage(pages.length, pageNum);
    }
    if (!response.next_cursor) break;
    cursor = response.next_cursor;
  }

  return pages;
}

module.exports = {
  DEFAULT_CATEGORY,
  OPTION_COLUMNS,
  resolveCorrectKeys,
  extractSourceImages,
  transformPage,
  transformPages,
  fetchDatabasePages,
};
