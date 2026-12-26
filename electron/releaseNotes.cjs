// Converts release notes from GitHub's Atom feed (rendered HTML) into clean plain text.
const NAMED_ENTITIES = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

const decodeHtmlEntities = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const isHex = entity[1]?.toLowerCase() === "x";
      const codePoint = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });

const htmlToPlainText = (value) => {
  if (typeof value !== "string") return "";
  let text = value.replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";
  if (!/[<&]/.test(text)) return text.trim();

  text = text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n\u0000LI\u0000")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|blockquote|pre|tr)>/gi, "\n\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<\/?(ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\s*\u0000LI\u0000\s*/g, "\n- ");

  text = decodeHtmlEntities(text);

  const lines = text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, "").replace(/^[ \t]+/g, ""));
  const normalized = [];
  for (const line of lines) {
    if (!line) {
      if (normalized.length > 0 && normalized[normalized.length - 1] !== "") {
        normalized.push("");
      }
    } else {
      normalized.push(line);
    }
  }
  while (normalized.length > 0 && normalized[normalized.length - 1] === "") {
    normalized.pop();
  }
  return normalized.join("\n");
};

const normalizeReleaseNotes = (notes) => {
  if (!notes) return undefined;
  if (typeof notes === "string") {
    return htmlToPlainText(notes) || undefined;
  }
  if (Array.isArray(notes)) {
    const entries = notes
      .map((entry) => {
        if (entry && typeof entry === "object") {
          const version = entry.version ? `v${entry.version}\n` : "";
          return `${version}${htmlToPlainText(entry.note ?? "")}`.trim();
        }
        return htmlToPlainText(entry ?? "");
      })
      .filter(Boolean);
    return entries.length > 0 ? entries.join("\n\n") : undefined;
  }
  return undefined;
};

module.exports = { htmlToPlainText, normalizeReleaseNotes };
