const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { resolveExtension, downloadQuestionImages } = require("../lib/images");

test("resolveExtension prefers valid URL extension and falls back to content-type", () => {
  assert.equal(resolveExtension("https://example.com/a/b.PNG?sig=123", "image/jpeg"), ".png");
  assert.equal(resolveExtension("https://example.com/a/b.jpeg", null), ".jpg");
  assert.equal(resolveExtension("https://example.com/download?id=9", "image/webp; charset=utf-8"), ".webp");
  assert.equal(resolveExtension("https://example.com/download", null), ".png");
});

test("downloadQuestionImages retries transient 500s, supports multiple images, and enforces concurrency", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "medpol-img-test-"));
  let attemptsForFirst = 0;
  let active = 0;
  let maxActive = 0;

  const mockFetch = async (url) => {
    active++;
    if (active > maxActive) maxActive = active;
    await new Promise((r) => setTimeout(r, 15));
    active--;

    if (url.includes("flaky") && attemptsForFirst === 0) {
      attemptsForFirst++;
      return { ok: false, status: 500, statusText: "Server Error" };
    }

    const bytes = new Uint8Array([137, 80, 78, 71]);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      async arrayBuffer() {
        return bytes.buffer;
      },
    };
  };

  const questions = [
    {
      id: "q1",
      sourceImages: [
        { url: "https://example.com/flaky.png" },
        { url: "https://example.com/second?noext=1" },
      ],
    },
    {
      id: "q2",
      sourceImages: [{ url: "https://example.com/third.jpg" }],
    },
  ];

  try {
    const result = await downloadQuestionImages(questions, tmpDir, {
      fetchFn: mockFetch,
      concurrency: 2,
      retries: 2,
      retryDelayMs: 1,
      sleepFn: async () => {},
      logger: { log() {} },
    });

    assert.equal(result.downloaded, 3);
    assert.ok(maxActive <= 2);
    assert.deepEqual(questions[0].images, ["images/q1.png", "images/q1-1.png"]);
    assert.deepEqual(questions[1].images, ["images/q2.jpg"]);
    assert.equal(fs.existsSync(path.join(tmpDir, "q1.png")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "q1-1.png")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "q2.jpg")), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloadQuestionImages throws on HTTP 404 and does not write corrupted error files", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "medpol-img-fail-"));
  const mockFetch = async () => ({
    ok: false,
    status: 404,
    statusText: "Not Found",
  });

  const questions = [
    { id: "broken-q", sourceImages: [{ url: "https://example.com/missing.png" }] },
  ];

  try {
    await assert.rejects(
      () =>
        downloadQuestionImages(questions, tmpDir, {
          fetchFn: mockFetch,
          retries: 1,
          retryDelayMs: 1,
          sleepFn: async () => {},
          logger: { log() {} },
        }),
      /Failed to download 1 image\(s\): broken-q\[0\]: HTTP 404/
    );
    assert.equal(fs.readdirSync(tmpDir).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
