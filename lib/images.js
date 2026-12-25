const fs = require("fs");
const path = require("path");

const VALID_IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".avif",
]);

const CONTENT_TYPE_TO_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveExtension(url, contentType) {
  try {
    const pathname = new URL(url).pathname;
    const ext = path.extname(pathname).toLowerCase();
    if (VALID_IMAGE_EXTENSIONS.has(ext)) {
      return ext === ".jpeg" ? ".jpg" : ext;
    }
  } catch {
    // Fall back to content-type lookup
  }

  if (typeof contentType === "string") {
    const mime = contentType.split(";")[0].trim().toLowerCase();
    if (CONTENT_TYPE_TO_EXT[mime]) {
      return CONTENT_TYPE_TO_EXT[mime];
    }
  }

  return ".png";
}

async function fetchImageWithRetries(url, options) {
  const { fetchFn, retries, timeoutMs, retryDelayMs, sleepFn } = options;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchFn(url, {
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const err = new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
        err.status = response.status;
        throw err;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (buffer.length === 0) {
        throw new Error("Empty image response body");
      }

      const contentType = response.headers?.get ? response.headers.get("content-type") : null;
      return { buffer, contentType };
    } catch (err) {
      lastError = err;
      const isClientError = err?.status >= 400 && err?.status < 500 && err?.status !== 429;
      if (isClientError || attempt === retries) {
        throw lastError;
      }
      await sleepFn(retryDelayMs * Math.pow(2, attempt));
    }
  }

  throw lastError;
}

/**
 * Downloads all question images with bounded concurrency, status checks, and retries.
 * Throws if any image fails after all retries so broken images are never deployed.
 */
async function downloadQuestionImages(questions, imagesDir, options = {}) {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const concurrency = Math.max(1, options.concurrency ?? 8);
  const retries = options.retries ?? 3;
  const timeoutMs = options.timeoutMs ?? 20000;
  const retryDelayMs = options.retryDelayMs ?? 400;
  const sleepFn = options.sleepFn ?? sleep;
  const logger = options.logger ?? console;

  fs.mkdirSync(imagesDir, { recursive: true });

  const jobs = [];
  for (const question of questions) {
    const sources = Array.isArray(question.sourceImages) ? question.sourceImages : [];
    question.images = new Array(sources.length);
    sources.forEach((source, index) => {
      jobs.push({ question, source, index });
    });
  }

  if (jobs.length === 0) {
    return { downloaded: 0 };
  }

  let nextIndex = 0;
  const failures = [];

  async function worker() {
    while (true) {
      const current = nextIndex++;
      if (current >= jobs.length) break;

      const { question, source, index } = jobs[current];
      try {
        const { buffer, contentType } = await fetchImageWithRetries(source.url, {
          fetchFn,
          retries,
          timeoutMs,
          retryDelayMs,
          sleepFn,
        });

        const ext = resolveExtension(source.url, contentType);
        const suffix = index > 0 ? `-${index}` : "";
        const filename = `${question.id}${suffix}${ext}`;
        const savePath = path.join(imagesDir, filename);
        fs.writeFileSync(savePath, buffer);
        question.images[index] = `images/${filename}`;
      } catch (err) {
        failures.push({
          questionId: question.id,
          index,
          message: err?.message || String(err),
        });
      }
    }
  }

  const workerCount = Math.min(concurrency, jobs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (failures.length > 0) {
    const summary = failures
      .slice(0, 10)
      .map((f) => `${f.questionId}[${f.index}]: ${f.message}`)
      .join("; ");
    throw new Error(`Failed to download ${failures.length} image(s): ${summary}`);
  }

  logger.log(`🖼️ Downloaded ${jobs.length} image(s) successfully.`);
  return { downloaded: jobs.length };
}

module.exports = {
  resolveExtension,
  downloadQuestionImages,
};
