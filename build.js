const path = require("path");
const { Client } = require("@notionhq/client");
require("dotenv").config();

const { fetchDatabasePages, transformPages } = require("./lib/notion");
const { downloadQuestionImages } = require("./lib/images");
const { prepareOutputDir, writeSiteFiles } = require("./lib/site-builder");

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function main() {
  const apiKey = process.env.NOTION_API_KEY;
  const databaseId = process.env.NOTION_DATABASE_ID;

  if (!apiKey || !databaseId) {
    throw new Error(
      "Missing required environment variables: NOTION_API_KEY and NOTION_DATABASE_ID must both be set."
    );
  }

  const rootDir = __dirname;
  const outputDir = path.join(rootDir, "dist");
  const srcDir = path.join(rootDir, "src");
  const assetsDir = path.join(rootDir, "assets");

  console.log("Fetching data from Notion...");
  const notion = new Client({ auth: apiKey });
  const pages = await fetchDatabasePages(notion, databaseId, {
    onPage: (totalFetched, pageNum) => {
      if (pageNum % 10 === 0) {
        console.log(`   ...fetched ${totalFetched} pages (${pageNum} API pages)`);
      }
    },
  });
  console.log(`Fetched ${pages.length} pages from Notion.`);

  const { questions, qualityReport } = transformPages(pages);

  if (questions.length === 0) {
    throw new Error(
      "No valid questions were processed (check that Notion rows contain 'Εκφώνηση' and at least one option)."
    );
  }

  prepareOutputDir(outputDir);
  await downloadQuestionImages(questions, path.join(outputDir, "images"));

  const stats = writeSiteFiles({
    questions,
    srcDir,
    assetsDir,
    outputDir,
  });

  console.log("\n📊 Data Quality Summary:");
  console.log(`   • Total Notion pages:        ${qualityReport.totalPages}`);
  console.log(`   • Valid questions published: ${qualityReport.validQuestions}`);
  console.log(`   • Skipped (missing title):   ${qualityReport.skippedMissingQuestion}`);
  console.log(`   • Skipped (missing options): ${qualityReport.skippedMissingOptions}`);
  console.log(`   • Missing correct answer:    ${qualityReport.unansweredCount}`);
  if (qualityReport.unmappedAnswerItems.length > 0) {
    console.log(`   • Unmapped answer tags:      ${qualityReport.unmappedAnswerItems.length}`);
    for (const item of qualityReport.unmappedAnswerItems) {
      console.log(
        `       - [${item.category}] #${item.uid ?? "?"} (${item.id}): ${item.unmapped.join(", ")}`
      );
    }
  }

  console.log("\n📦 Build Output Summary:");
  console.log(`   • Build version:             ${stats.version}`);
  console.log(`   • Courses generated:         ${stats.courseCount}`);
  console.log(`   • manifest.json:             ${formatKB(stats.manifestBytes)}`);
  console.log(`   • search-index.json:         ${formatKB(stats.searchIndexBytes)}`);
  console.log(`   • Largest course chunk:      ${formatKB(stats.maxCourseBytes)}`);
  console.log("\n✅ Build complete! Output written to ./dist");
}

main().catch((error) => {
  console.error("❌ Build failed:", error?.stack || error?.message || error);
  process.exit(1);
});
