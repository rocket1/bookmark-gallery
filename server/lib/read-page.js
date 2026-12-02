// Fetches a web page and reduces it to plain text for a prompt. Returns null
// when the page can't be read (error status, not HTML/text, bot check, …), so
// callers fall back to whatever metadata they already have.

const TIMEOUT_MS = 10000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_CHARS = 12000;
// Same idea as BOT_CHECK_TITLE in pages/bookmarks.js: interstitials aren't the page.
const BOT_CHECK = /prove your humanity|just a moment\.\.\.|attention required|verify(ing)? you are (a )?human|are you a robot|security check|access denied|checking your browser/i;
// A short page that only says it needs cookies, JavaScript or a sign-in is a gate in front of the
// content (the helper never sends the person's cookies), so it's treated as unreadable. Longer
// gates are left to the model (content_visible in tasks/analyze-site.js).
const GATE_MAX_CHARS = 600;
const GATE = /cookies? (are |is )?(required|disabled|must be enabled)|cookies disabled|enable (your )?(cookies|javascript)|javascript (is )?(required|disabled)|(sign|log) ?in to (continue|view|see)|you must (sign|log) ?in|please (sign|log) ?in/i;

export async function readPage(url) {
  let res;
  try {
    res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // An honest client name; no spoofed browser user agent.
      headers: { "User-Agent": "PackratHelper/0.1", Accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const type = res.headers.get("content-type") || "";
  if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) return null;

  const html = await readCapped(res);
  const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").trim();
  if (BOT_CHECK.test(title)) return null;

  const text = decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|p|div|li|h[1-6]|tr|section|article|header|footer)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_CHARS);
  if (text.length < 40) return null; // an empty shell (e.g. a JavaScript-only app)
  if (text.length < GATE_MAX_CHARS && GATE.test(text)) return null;
  return { title, text, finalUrl: res.url };
}

async function readCapped(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[code.toLowerCase()] ?? m;
  });
}
