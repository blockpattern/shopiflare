// Compact, dependency-free user-agent classification for analytics. It only has to answer four questions: is this a bot, and which
// device class, browser and OS. The raw User-Agent is never stored: callers keep only the three short labels returned here.
//
// Inputs besides the User-Agent string: the Client Hint headers `Sec-CH-UA-Mobile` ("?1" / "?0") and `Sec-CH-UA-Platform`
// (a quoted string such as "Android"). Chromium browsers send them; Safari and Firefox do not. The beacon also sends the viewport
// width (`w`), which is the only way to tell an iPad that identifies itself as a Mac (iPadOS 13+ "desktop-class browsing").

import type { Device } from "./types.ts";

export interface UaHints {
  /** Raw `Sec-CH-UA-Mobile` header value: "?1", "?0" or null when not sent. */
  mobile?: string | null;
  /** Raw `Sec-CH-UA-Platform` header value, quotes included (for example `"Android"`), or null. */
  platform?: string | null;
  /** Viewport width in CSS pixels from the beacon, or null. */
  width?: number | null;
}

export interface ParsedUa {
  device: Device;
  browser: string;
  os: string;
}

/**
 * Crawlers, link-preview fetchers, monitors, headless browsers and HTTP libraries. The beacon is sent by JavaScript, so most of these
 * never reach us, but some (headless Chrome, Lighthouse, Google's renderer) do run scripts and must not count as visitors.
 */
const BOT_RE =
  /bot|crawl|spider|slurp|facebookexternalhit|bingpreview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|preview|prerender|phantomjs|selenium|webdriver|playwright|puppeteer|curl\/|wget|python|go-http|java\/|okhttp|libwww|httpclient|scrapy|node-fetch|axios|postman|insomnia|apache-|ia_archiver|archive\.org|datadog|statuscake|inspectiontool|read-aloud|favicon|fetcher|checker|scanner/i;

/** True for anything that is not a real browser session. An empty or non-browser User-Agent counts as a bot. */
export function isBot(ua: string | null | undefined): boolean {
  if (!ua) return true;
  const s = ua.trim();
  if (s.length < 12 || s.length > 1024) return true;
  // Every real browser starts with Mozilla/ (or the old Opera/ form). HTTP libraries and most scripted clients do not.
  if (!/^(Mozilla|Opera)\//.test(s)) return true;
  // "Cubot" is a phone brand whose model name appears in real Android user agents.
  return BOT_RE.test(s.replace(/cubot/gi, ""));
}

function platformHint(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.replace(/"/g, "").trim().toLowerCase();
  switch (v) {
    case "android": return "Android";
    case "ios": return "iOS";
    case "windows": return "Windows";
    case "macos": return "macOS";
    case "linux": return "Linux";
    case "chrome os":
    case "chromeos": return "ChromeOS";
    default: return null;
  }
}

function detectOs(ua: string, hint: string | null): string {
  // Order matters: Android and ChromeOS user agents also say "Linux"; iPad/iPhone also say "Mac OS X".
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (/Android/.test(ua)) return "Android";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh|Mac OS X/.test(ua)) return "macOS";
  if (/Linux|X11|Ubuntu|Fedora/.test(ua)) return "Linux";
  return hint ?? "Other";
}

// Ordered: the first match wins. In-app browsers and Chromium derivatives all contain "Chrome/" or "Safari/", so they come first.
const BROWSERS: [RegExp, string][] = [
  [/Instagram/, "Instagram"], // before Facebook: some Instagram builds also carry Facebook tokens
  [/FBAN|FBAV|FB_IAB|FBIOS/, "Facebook"],
  [/musical_ly|BytedanceWebview|TikTok|trill_/i, "TikTok"],
  [/MSIE |Trident\//, "Internet Explorer"],
  [/EdgA?\/|EdgiOS\/|Edge\//, "Edge"],
  [/OPR\/|OPT\/|OPiOS\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Vivaldi\//, "Vivaldi"],
  [/YaBrowser\//, "Yandex"],
  [/UCBrowser\/|UCWEB/, "UC Browser"],
  [/DuckDuckGo\//, "DuckDuckGo"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
];

function detectBrowser(ua: string, os: string): string {
  for (const [re, name] of BROWSERS) {
    if (!re.test(ua)) continue;
    // An Android WebView ("; wv)") is Chrome's engine inside someone else's app, not Chrome the browser.
    if (name === "Chrome" && /; wv\)/.test(ua)) return "WebView";
    return name;
  }
  if (/Safari\//.test(ua)) return "Safari";
  // iOS web views (apps that embed WKWebView) have AppleWebKit and Mobile/ but no Safari/ token.
  if (os === "iOS" && /AppleWebKit/.test(ua)) return "WebView";
  return "Other";
}

/** Width at or under which a Mac-looking Safari is treated as an iPad (see below). */
const IPAD_MAX_VIEWPORT = 1024;

export function parseUserAgent(uaRaw: string | null | undefined, hints: UaHints = {}): ParsedUa {
  const ua = (uaRaw ?? "").slice(0, 1024);
  const hintOs = platformHint(hints.platform);
  let os = detectOs(ua, hintOs);
  const browser = detectBrowser(ua, os);

  const mobileHint = hints.mobile?.trim();
  let device: Device = "desktop";

  if (/iPad/.test(ua) || /Tablet|Kindle|Silk\/|PlayBook|Nexus 7|Nexus 9|SM-T\d|Tab /.test(ua)) {
    device = "tablet";
  } else if (/iPhone|iPod|Windows Phone|IEMobile|BlackBerry|Opera Mini|Opera Mobi/.test(ua)) {
    device = "mobile";
  } else if (os === "Android") {
    // Android phones say "Mobile" in the user agent, tablets do not. Chromium's hint agrees when present.
    if (mobileHint === "?1" || /Mobile/.test(ua)) device = "mobile";
    else device = "tablet";
  } else if (mobileHint === "?1") {
    device = "mobile";
  } else if (os === "macOS" && browser === "Safari" && mobileHint !== "?0") {
    // iPadOS 13+ sends a Macintosh user agent and, unlike Chromium, no Client Hints. A real Mac with Safari rarely has a window this
    // narrow, so a small viewport is the best signal available. The width is the viewport (not the screen), so a small iPad in
    // landscape or an iPad Pro will still count as a desktop: a known, accepted miss.
    const w = hints.width;
    if (typeof w === "number" && w > 0 && w <= IPAD_MAX_VIEWPORT) {
      device = "tablet";
      os = "iOS";
    }
  }

  // Consoles and smart TVs have no device class of their own here; their OS is unknown to us.
  if (/PlayStation|Xbox|Nintendo|SMART-TV|SmartTV|Tizen|Web0S|WebOS|Roku|AppleTV/i.test(ua)) os = hintOs ?? "Other";

  return { device, browser, os };
}

/** Width bucket stored instead of the raw viewport width (so the privacy text can say "rough size band"). */
export function screenBucket(width: number | null | undefined): string | null {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 20_000) return null;
  if (width < 480) return "xs";
  if (width < 768) return "sm";
  if (width < 1024) return "md";
  if (width < 1440) return "lg";
  return "xl";
}
