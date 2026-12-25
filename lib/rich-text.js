/**
 * Escapes HTML special characters so untrusted/medical strings (e.g. "pO2<60 mmHg")
 * never break DOM parsing or introduce XSS.
 */
function escapeHtml(str) {
  if (typeof str !== "string") return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Allows only explicit http(s) URLs in rendered hyperlinks.
 */
function isSafeHttpUrl(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Concatenates ALL Notion rich_text / title segments (preventing truncation) and
 * returns both plain text and strictly escaped HTML preserving safe inline formatting,
 * line breaks, and http(s) links.
 */
function extractRichText(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return null;
  }

  const plainParts = [];
  const htmlParts = [];

  for (const segment of segments) {
    const text = typeof segment?.plain_text === "string" ? segment.plain_text : "";
    if (!text) continue;

    plainParts.push(text);

    let chunk = escapeHtml(text).replace(/\r?\n/g, "<br>");
    const ann = segment.annotations || {};

    if (ann.code) chunk = `<code>${chunk}</code>`;
    if (ann.bold) chunk = `<strong>${chunk}</strong>`;
    if (ann.italic) chunk = `<em>${chunk}</em>`;
    if (ann.underline) chunk = `<u>${chunk}</u>`;
    if (ann.strikethrough) chunk = `<s>${chunk}</s>`;

    if (segment.href && isSafeHttpUrl(segment.href)) {
      const safeHref = escapeHtml(segment.href.trim());
      chunk = `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${chunk}</a>`;
    }

    htmlParts.push(chunk);
  }

  const plain = plainParts.join("");
  if (!plain.trim()) {
    return null;
  }

  return {
    plain,
    html: htmlParts.join(""),
  };
}

module.exports = {
  escapeHtml,
  isSafeHttpUrl,
  extractRichText,
};
