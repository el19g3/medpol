const crypto = require("crypto");

const GREEK_TO_LATIN = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th",
  ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p",
  ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};

const LATIN_KEY_TO_GREEK = {
  A: "Α",
  B: "Β",
  G: "Γ",
  D: "Δ",
  E: "Ε",
  ST: "ΣΤ",
};

/**
 * Normalizes Greek & Latin text for accent- and final-sigma-insensitive matching.
 */
function normalizeGreek(text) {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes semester labels such as Latin "7o" / "8o" into Greek "7ο" / "8ο".
 */
function normalizeSemester(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[oO]/g, "ο");
}

/**
 * Extracts numeric sort key from a semester label ("4ο" -> 4, "10ο" -> 10).
 */
function semesterOrder(semester) {
  if (!semester) return Number.POSITIVE_INFINITY;
  const match = String(semester).match(/\d+/);
  return match ? Number.parseInt(match[0], 10) : Number.POSITIVE_INFINITY;
}

/**
 * Generates a deterministic, ASCII-safe, collision-resistant filename slug for a course name.
 */
function slugifyCourse(name) {
  const normalized = normalizeGreek(name || "course");
  let transliterated = "";
  for (const ch of normalized) {
    if (GREEK_TO_LATIN[ch]) {
      transliterated += GREEK_TO_LATIN[ch];
    } else if (/[a-z0-9]/.test(ch)) {
      transliterated += ch;
    } else {
      transliterated += "-";
    }
  }
  const base = transliterated.replace(/-+/g, "-").replace(/^-|-$/g, "") || "course";
  const shortHash = crypto.createHash("sha256").update(String(name || "")).digest("hex").slice(0, 6);
  return `${base.slice(0, 48)}-${shortHash}`;
}

/**
 * Strips leading option markers such as "Α. ", "Β) ", "ΣΤ. " from option text.
 */
function stripOptionPrefix(text) {
  if (typeof text !== "string") return "";
  return text.trim().replace(/^(?:ΣΤ|στ|ST|st|[Α-Ωα-ωA-Za-z])[.)]\s*/, "").trim();
}

/**
 * Normalizes an option key ("Α".."ΣΤ") including accidental Latin lookalikes.
 */
function normalizeOptionKey(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
  return LATIN_KEY_TO_GREEK[cleaned] || cleaned;
}

module.exports = {
  normalizeGreek,
  normalizeSemester,
  semesterOrder,
  slugifyCourse,
  stripOptionPrefix,
  normalizeOptionKey,
};
