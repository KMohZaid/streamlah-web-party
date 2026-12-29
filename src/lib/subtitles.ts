// SRT, VTT and ASS subtitle parser (adapted from tg-movie-player/player/src/subs.js).

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(s: string): number {
  const m = String(s).trim().replace(",", ".").split(":");
  const sec = parseFloat(m.pop() || "0") || 0;
  const min = parseInt(m.pop() || "0", 10) || 0;
  const hr = parseInt(m.pop() || "0", 10) || 0;
  return hr * 3600 + min * 60 + sec;
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, "").replace(/\{[^}]*\}/g, "");

function parseAss(text: string): SubtitleCue[] {
  const out: SubtitleCue[] = [];
  let fields: string[] | null = null;
  for (const line of text.split("\n")) {
    if (/^Format:/i.test(line) && !fields) {
      const f = line
        .slice(7)
        .split(",")
        .map((s) => s.trim().toLowerCase());
      if (f.includes("text")) fields = f;
    } else if (/^Dialogue:/i.test(line) && fields) {
      const parts = line.slice(9).split(",");
      const row: Record<string, string> = {};
      fields.forEach((k, i) => {
        row[k] = i === fields!.length - 1 ? parts.slice(i).join(",") : parts[i] || "";
      });
      const body = stripTags(String(row.text || "").replace(/\\N/gi, "\n")).trim();
      if (body) {
        out.push({
          start: parseTimestamp(row.start || "0"),
          end: parseTimestamp(row.end || "0"),
          text: body,
        });
      }
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

export function parseSubtitles(raw: string, format?: string): SubtitleCue[] {
  const text = raw.replace(/\r/g, "").replace(/^\ufeff/, "");
  if (format === "ass" || /^\[Script Info\]/m.test(text)) return parseAss(text);
  const out: SubtitleCue[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, b] = lines[at].split("-->");
    const body = stripTags(lines.slice(at + 1).join("\n")).trim();
    if (body) {
      out.push({
        start: parseTimestamp(a),
        end: parseTimestamp((b || "").trim().split(/\s+/)[0]),
        text: body,
      });
    }
  }
  return out;
}
