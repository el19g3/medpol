const fs = require("fs");
const path = require("path");
const { normalizeGreek, normalizeOptionKey } = require("./normalize");

const CANONICAL_KEYS = ["Α", "Β", "Γ", "Δ", "Ε", "ΣΤ"];

const OPTION_LINE_RE = /^(ΣΤ|[ΑΒΓΔΕABCDE])(?:[.\)\s]+)(.*)$/;
const INLINE_BETA_SPLIT_RE = /\s+[ΒβB](?:[.\)\s]+)(.+)$/;

const RAW_KEY_MAP = {
  A: "Α",
  B: "Β",
  C: "Γ",
  D: "Δ",
  E: "Ε",
  G: "Γ",
  Α: "Α",
  Β: "Β",
  Γ: "Γ",
  Δ: "Δ",
  Ε: "Ε",
  ΣΤ: "ΣΤ",
};

function mapRawKey(raw) {
  const upper = String(raw || "").trim().toUpperCase();
  return RAW_KEY_MAP[upper] || normalizeOptionKey(upper);
}

function cleanWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function isContinuationBackLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("##")) return true;
  return OPTION_LINE_RE.test(trimmed);
}

function isEmojiOnly(text) {
  const stripped = String(text || "").replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]+/gu, "");
  return stripped.length === 0;
}

/**
 * Computes a canonical accent/case/punctuation-insensitive signature for exact deduplication.
 */
function computeQuestionSignature(stem, optionPlainTexts) {
  const normStem = normalizeGreek(stem).replace(/[?:;.,!]+$/g, "").trim();
  const normOpts = optionPlainTexts.map((t) => normalizeGreek(t)).join("|");
  return `${normStem}||${normOpts}`;
}

/**
 * Resolves a single answer line against the question's parsed options.
 * Prefers exact normalized text match first (which rescues mistyped option letters
 * such as Set #3 L636 where option Ε was mistyped as Γ), then prefix text match,
 * then fallback by option key.
 */
function resolveAnswerLine(rawBackLine, options) {
  const trimmed = rawBackLine.trim();
  const match = trimmed.match(OPTION_LINE_RE);
  const rawKey = match ? mapRawKey(match[1]) : "";
  const rawAnswerText = match ? cleanWhitespace(match[2]) : cleanWhitespace(trimmed);
  const normAns = normalizeGreek(rawAnswerText);

  if (normAns) {
    const exactMatches = options.filter((opt) => normalizeGreek(opt.plainText) === normAns);
    if (exactMatches.length === 1) {
      return { key: exactMatches[0].key, method: "exact-text" };
    }
    // If multiple options had identical text (unlikely), disambiguate with rawKey
    if (exactMatches.length > 1 && rawKey) {
      const keyHit = exactMatches.find((opt) => opt.key === rawKey);
      if (keyHit) return { key: keyHit.key, method: "exact-text+key" };
    }

    // Prefix match handles Anki back fields that truncated the last wrapped word(s)
    if (normAns.length >= 12) {
      const prefixMatches = options.filter((opt) => {
        const normOpt = normalizeGreek(opt.plainText);
        return normOpt.startsWith(normAns) || normAns.startsWith(normOpt);
      });
      if (prefixMatches.length === 1) {
        return { key: prefixMatches[0].key, method: "prefix-text" };
      }
      if (prefixMatches.length > 1 && rawKey) {
        const keyHit = prefixMatches.find((opt) => opt.key === rawKey);
        if (keyHit) return { key: keyHit.key, method: "prefix-text+key" };
      }
    }
  }

  if (rawKey) {
    const byKey = options.find((opt) => opt.key === rawKey);
    if (byKey) {
      return { key: byKey.key, method: "key-fallback" };
    }
  }

  return { key: null, method: "unmatched" };
}

/**
 * Parses a single Survival Set Anki-TSV text blob into cleaned question records.
 */
function parseSurvivalContent(rawContent, { group = null, sourceName = "input.txt" } = {}) {
  const lines = String(rawContent || "").replace(/^\uFEFF/, "").split(/\r?\n/);

  const rawChunks = [];
  let buf = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tabIdx = line.indexOf("\t");
    if (tabIdx !== -1) {
      const left = line.slice(0, tabIdx);
      const right = line.slice(tabIdx + 1);
      buf.push(left);
      rawChunks.push({
        endLine: i + 1,
        frontLines: buf,
        backLines: [right],
      });
      buf = [];
    } else {
      buf.push(line);
    }
  }

  // Handle trailing lines after the last tab line (if any)
  if (buf.length > 0 && rawChunks.length > 0) {
    const nonEmpty = buf.filter((l) => l.trim().length > 0);
    if (nonEmpty.length > 0 && nonEmpty.every((l) => isContinuationBackLine(l))) {
      rawChunks[rawChunks.length - 1].backLines.push(...buf);
    }
  }

  // Re-attach post-tab continuation lines (leaked multi-answers, ## notes, and wrapped
  // tails of multi-line back answers) that landed at the top of the next chunk's frontLines.
  let recoveredPostTabLines = 0;
  let recoveredWrappedBackTails = 0;

  function parseChunkOptionTexts(frontLines) {
    const opts = [];
    for (const rawLine of frontLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const optMatch = trimmed.match(OPTION_LINE_RE);
      if (optMatch) {
        opts.push(cleanWhitespace(optMatch[2]));
      } else if (opts.length > 0) {
        opts[opts.length - 1] = cleanWhitespace(`${opts[opts.length - 1]} ${trimmed}`);
      }
    }
    return opts.map((t) => normalizeGreek(t)).filter(Boolean);
  }

  for (let k = 0; k < rawChunks.length - 1; k++) {
    const nextFront = rawChunks[k + 1].frontLines;
    const curBack = rawChunks[k].backLines;
    const curNormOptions = parseChunkOptionTexts(rawChunks[k].frontLines);

    while (nextFront.length > 0) {
      const candidate = nextFront[0];
      if (isContinuationBackLine(candidate)) {
        curBack.push(nextFront.shift());
        recoveredPostTabLines++;
        continue;
      }

      // Check if candidate is the wrapped tail of the current back line (e.g. an option
      // wrapped across 2 lines in Anki was copied verbatim into the back field).
      const lastBack = curBack[curBack.length - 1] || "";
      const lastMatch = lastBack.trim().match(OPTION_LINE_RE);
      const lastBackText = normalizeGreek(lastMatch ? lastMatch[2] : lastBack);
      const candidateNorm = normalizeGreek(candidate);

      if (lastBackText && candidateNorm) {
        const combined = `${lastBackText} ${candidateNorm}`;
        const completesOption = curNormOptions.some(
          (optNorm) =>
            optNorm !== lastBackText &&
            optNorm.startsWith(lastBackText) &&
            (optNorm === combined || optNorm.startsWith(`${combined} `))
        );
        if (completesOption) {
          curBack[curBack.length - 1] = `${lastBack.trim()} ${candidate.trim()}`;
          nextFront.shift();
          recoveredWrappedBackTails++;
          continue;
        }
      }

      break;
    }
  }

  const questions = [];
  const report = {
    sourceName,
    group,
    rawRecordCount: rawChunks.length,
    parsedCount: 0,
    recoveredPostTabLines,
    recoveredWrappedBackTails,
    multiAnswerCount: 0,
    justificationCount: 0,
    strippedEmojiNotes: 0,
    repairedMergedOptions: [],
    repairedDuplicateKeys: [],
    errors: [],
  };

  for (const chunk of rawChunks) {
    const stemParts = [];
    const options = [];

    for (const rawLine of chunk.frontLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const optMatch = trimmed.match(OPTION_LINE_RE);
      if (optMatch) {
        const key = mapRawKey(optMatch[1]);
        options.push({
          rawKey: optMatch[1],
          key,
          plainText: cleanWhitespace(optMatch[2]),
        });
      } else if (options.length === 0) {
        stemParts.push(trimmed);
      } else {
        options[options.length - 1].plainText = cleanWhitespace(
          `${options[options.length - 1].plainText} ${trimmed}`
        );
      }
    }

    const stem = cleanWhitespace(stemParts.join(" "));

    // Repair merged Α + β option line (e.g. Set #3 L366: "Α Νόσος Goodpasture β Νόσος Wegener")
    const keysBefore = options.map((o) => o.key);
    if (
      options.length === 4 &&
      keysBefore.join(",") === "Α,Γ,Δ,Ε" &&
      INLINE_BETA_SPLIT_RE.test(options[0].plainText)
    ) {
      const splitMatch = options[0].plainText.match(INLINE_BETA_SPLIT_RE);
      const alphaText = cleanWhitespace(options[0].plainText.slice(0, splitMatch.index));
      const betaText = cleanWhitespace(splitMatch[1]);
      options[0].plainText = alphaText;
      options.splice(1, 0, { rawKey: "β", key: "Β", plainText: betaText });
      report.repairedMergedOptions.push({
        sourceName,
        line: chunk.endLine,
        stem: stem.slice(0, 80),
      });
    }

    // Repair duplicate/typo option keys positionally when options are present in order
    const keysCurrent = options.map((o) => o.key);
    const expectedKeys = CANONICAL_KEYS.slice(0, options.length);
    if (options.length >= 2 && options.length <= CANONICAL_KEYS.length && keysCurrent.join(",") !== expectedKeys.join(",")) {
      report.repairedDuplicateKeys.push({
        sourceName,
        line: chunk.endLine,
        before: keysCurrent,
        after: expectedKeys,
        stem: stem.slice(0, 80),
      });
      options.forEach((opt, idx) => {
        opt.key = expectedKeys[idx];
      });
    }

    // Format each option to Notion's standard "Α. ..." convention
    const formattedOptions = options.map((opt) => ({
      key: opt.key,
      plainText: opt.plainText,
      formatted: `${opt.key}. ${opt.plainText}`,
    }));

    // Resolve back lines into correct keys + ## justification notes
    const matchedKeys = new Set();
    const notes = [];
    for (const backLine of chunk.backLines) {
      const trimmed = backLine.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("##")) {
        const noteText = cleanWhitespace(trimmed.replace(/^#+/, ""));
        if (!noteText || isEmojiOnly(noteText)) {
          report.strippedEmojiNotes++;
        } else {
          notes.push(noteText);
        }
        continue;
      }

      const resolved = resolveAnswerLine(trimmed, formattedOptions);
      if (resolved.key) {
        matchedKeys.add(resolved.key);
      } else {
        report.errors.push({
          sourceName,
          line: chunk.endLine,
          type: "UNMATCHED_ANSWER",
          detail: trimmed,
        });
      }
    }

    const correctKeys = formattedOptions
      .map((opt) => opt.key)
      .filter((key) => matchedKeys.has(key));

    if (!stem) {
      report.errors.push({ sourceName, line: chunk.endLine, type: "EMPTY_STEM" });
      continue;
    }
    if (formattedOptions.length < 2) {
      report.errors.push({
        sourceName,
        line: chunk.endLine,
        type: "INSUFFICIENT_OPTIONS",
        count: formattedOptions.length,
      });
      continue;
    }
    if (correctKeys.length === 0) {
      report.errors.push({
        sourceName,
        line: chunk.endLine,
        type: "NO_CORRECT_KEYS",
        stem: stem.slice(0, 80),
      });
      continue;
    }

    const justification = notes.length > 0 ? notes.join("\n") : null;
    if (correctKeys.length > 1) report.multiAnswerCount++;
    if (justification) report.justificationCount++;

    const signature = computeQuestionSignature(
      stem,
      formattedOptions.map((o) => o.plainText)
    );

    questions.push({
      sourceName,
      sourceLine: chunk.endLine,
      group,
      stem,
      options: formattedOptions,
      correctKeys,
      justification,
      signature,
    });
  }

  report.parsedCount = questions.length;
  return { questions, report };
}

/**
 * Parses and deduplicates multiple Survival Set files in order.
 * Keeps the earliest occurrence (Set 1 -> Set 2 -> Set 3) and flags any answer conflicts.
 */
function parseSurvivalFiles(fileSpecs) {
  const allParsed = [];
  const fileReports = [];

  for (const spec of fileSpecs) {
    const raw = fs.readFileSync(spec.path, "utf8");
    const { questions, report } = parseSurvivalContent(raw, {
      group: spec.group ?? null,
      sourceName: spec.sourceName || path.basename(spec.path),
    });
    allParsed.push(...questions);
    fileReports.push(report);
  }

  const seenBySignature = new Map();
  const uniqueQuestions = [];
  const duplicatesSkipped = [];
  const answerConflicts = [];

  for (const q of allParsed) {
    const existing = seenBySignature.get(q.signature);
    if (!existing) {
      seenBySignature.set(q.signature, q);
      uniqueQuestions.push(q);
      continue;
    }

    const sameAnswers = existing.correctKeys.join(",") === q.correctKeys.join(",");
    if (!sameAnswers) {
      answerConflicts.push({
        signature: q.signature,
        kept: {
          sourceName: existing.sourceName,
          line: existing.sourceLine,
          correctKeys: existing.correctKeys,
        },
        duplicate: {
          sourceName: q.sourceName,
          line: q.sourceLine,
          correctKeys: q.correctKeys,
        },
      });
    }

    // Preserve justification if duplicate had one and original didn't
    if (!existing.justification && q.justification) {
      existing.justification = q.justification;
    }

    duplicatesSkipped.push({
      stem: q.stem.slice(0, 90),
      keptFrom: `${existing.sourceName}:L${existing.sourceLine}`,
      skippedFrom: `${q.sourceName}:L${q.sourceLine}`,
      sameAnswers,
    });
  }

  const totalErrors = fileReports.reduce((sum, r) => sum + r.errors.length, 0);

  return {
    questions: uniqueQuestions,
    summary: {
      totalRawRecords: fileReports.reduce((sum, r) => sum + r.rawRecordCount, 0),
      totalParsed: allParsed.length,
      uniqueCount: uniqueQuestions.length,
      duplicatesSkippedCount: duplicatesSkipped.length,
      answerConflictsCount: answerConflicts.length,
      multiAnswerCount: uniqueQuestions.filter((q) => q.correctKeys.length > 1).length,
      justificationCount: uniqueQuestions.filter((q) => Boolean(q.justification)).length,
      totalErrors,
      fileReports,
      duplicatesSkipped,
      answerConflicts,
    },
  };
}

module.exports = {
  CANONICAL_KEYS,
  computeQuestionSignature,
  parseSurvivalContent,
  parseSurvivalFiles,
};
