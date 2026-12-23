import { describe, expect, it } from "vitest";
import { isBot, parseUserAgent, screenBucket, type UaHints } from "../src/analytics/ua.ts";

// Real user-agent strings (captured from browsers and vendor documentation). [name, ua, hints, expected]
type Row = [string, string, UaHints, { device: string; browser: string; os: string }];

const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const SAFARI_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

const TABLE: Row[] = [
  ["Chrome Windows", CHROME_WIN, {}, { device: "desktop", browser: "Chrome", os: "Windows" }],
  ["Chrome Windows with hints", CHROME_WIN, { mobile: "?0", platform: '"Windows"' }, { device: "desktop", browser: "Chrome", os: "Windows" }],
  ["Edge Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0", {}, { device: "desktop", browser: "Edge", os: "Windows" }],
  ["Edge Android", "Mozilla/5.0 (Linux; Android 10; HD1913) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 EdgA/126.0.0.0", {}, { device: "mobile", browser: "Edge", os: "Android" }],
  ["Edge iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/125.0.2535.60 Mobile/15E148 Safari/605.1.15", {}, { device: "mobile", browser: "Edge", os: "iOS" }],
  ["Legacy Edge", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19582", {}, { device: "desktop", browser: "Edge", os: "Windows" }],
  ["Firefox Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0", {}, { device: "desktop", browser: "Firefox", os: "Windows" }],
  ["Firefox Linux", "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0", {}, { device: "desktop", browser: "Firefox", os: "Linux" }],
  ["Firefox macOS", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0", {}, { device: "desktop", browser: "Firefox", os: "macOS" }],
  ["Firefox Android phone", "Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0", {}, { device: "mobile", browser: "Firefox", os: "Android" }],
  ["Firefox Android tablet", "Mozilla/5.0 (Android 13; Tablet; rv:127.0) Gecko/127.0 Firefox/127.0", {}, { device: "tablet", browser: "Firefox", os: "Android" }],
  ["Firefox iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/127.0 Mobile/15E148 Safari/605.1.15", {}, { device: "mobile", browser: "Firefox", os: "iOS" }],
  ["Safari macOS", SAFARI_MAC, {}, { device: "desktop", browser: "Safari", os: "macOS" }],
  ["Safari macOS, wide window", SAFARI_MAC, { width: 1512 }, { device: "desktop", browser: "Safari", os: "macOS" }],
  ["Safari iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", {}, { device: "mobile", browser: "Safari", os: "iOS" }],
  ["Safari iPad (old style)", "Mozilla/5.0 (iPad; CPU OS 12_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1", {}, { device: "tablet", browser: "Safari", os: "iOS" }],
  ["iPadOS posing as a Mac (narrow viewport)", SAFARI_MAC, { width: 820 }, { device: "tablet", browser: "Safari", os: "iOS" }],
  ["iPadOS posing as a Mac, portrait iPad Pro", SAFARI_MAC, { width: 1024 }, { device: "tablet", browser: "Safari", os: "iOS" }],
  ["Mac Chrome is never an iPad", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", { width: 800 }, { device: "desktop", browser: "Chrome", os: "macOS" }],
  ["Chrome iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1", {}, { device: "mobile", browser: "Chrome", os: "iOS" }],
  ["Chrome Android phone", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36", { mobile: "?1", platform: '"Android"' }, { device: "mobile", browser: "Chrome", os: "Android" }],
  ["Chrome Android tablet", "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", { mobile: "?0", platform: '"Android"' }, { device: "tablet", browser: "Chrome", os: "Android" }],
  ["Chrome Android tablet, no hints", "Mozilla/5.0 (Linux; Android 13; Lenovo TB-J606F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", {}, { device: "tablet", browser: "Chrome", os: "Android" }],
  ["Chrome Linux", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", {}, { device: "desktop", browser: "Chrome", os: "Linux" }],
  ["Chrome ChromeOS", "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", {}, { device: "desktop", browser: "Chrome", os: "ChromeOS" }],
  ["Samsung Internet phone", "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36", {}, { device: "mobile", browser: "Samsung Internet", os: "Android" }],
  ["Opera desktop", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 OPR/111.0.0.0", {}, { device: "desktop", browser: "Opera", os: "Windows" }],
  ["Opera Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36 OPR/80.0.0.0", {}, { device: "mobile", browser: "Opera", os: "Android" }],
  ["Opera Mini", "Opera/9.80 (Android; Opera Mini/36.2.2254/119.132; U; id) Presto/2.12.423 Version/12.16", {}, { device: "mobile", browser: "Opera", os: "Android" }],
  ["Facebook app Android", "Mozilla/5.0 (Linux; Android 13; SM-A546B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.40.108;]", {}, { device: "mobile", browser: "Facebook", os: "Android" }],
  ["Facebook app iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/467.0.0.37.108;FBBV/588036346;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]", {}, { device: "mobile", browser: "Facebook", os: "iOS" }],
  ["Instagram app iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 336.0.0.19.113 (iPhone14,5; iOS 17_5; en_US; en-US; scale=3.00; 1170x2532; 584912010)", {}, { device: "mobile", browser: "Instagram", os: "iOS" }],
  ["Instagram app Android", "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 Instagram 335.0.0.38.98 Android (34/14; 480dpi; 1080x2340; samsung; SM-S918B; dm3q; qcom; en_US; 580312345)", {}, { device: "mobile", browser: "Instagram", os: "Android" }],
  ["TikTok app Android", "Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 trill_2023407030 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/34.7.3 ByteLocale/en", {}, { device: "mobile", browser: "TikTok", os: "Android" }],
  ["TikTok app iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_34.7.0 BytedanceWebview/d8a21c6", {}, { device: "mobile", browser: "TikTok", os: "iOS" }],
  ["Generic Android WebView", "Mozilla/5.0 (Linux; Android 12; Pixel 6 Build/SD1A.210817.036; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36", {}, { device: "mobile", browser: "WebView", os: "Android" }],
  ["Generic iOS WebView", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", {}, { device: "mobile", browser: "WebView", os: "iOS" }],
  ["Internet Explorer 11", "Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko", {}, { device: "desktop", browser: "Internet Explorer", os: "Windows" }],
  ["Vivaldi", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Vivaldi/6.8.3381.50", {}, { device: "desktop", browser: "Vivaldi", os: "Windows" }],
  ["Kindle Fire (Silk)", "Mozilla/5.0 (Linux; Android 9; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/126.4.1 like Chrome/126.0.6478.122 Safari/537.36", {}, { device: "tablet", browser: "Chrome", os: "Android" }],
  ["Unknown browser keeps a label", "Mozilla/5.0 (compatible; SomeBrowser/1.0)", { platform: '"Linux"' }, { device: "desktop", browser: "Other", os: "Linux" }],
];

describe("parseUserAgent", () => {
  it.each(TABLE)("%s", (_name, ua, hints, expected) => {
    expect(parseUserAgent(ua, hints)).toEqual(expected);
    expect(isBot(ua)).toBe(false);
  });

  it("covers at least 30 real user agents", () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(30);
  });

  it("falls back to the platform hint when the user agent names no OS", () => {
    expect(parseUserAgent("Mozilla/5.0 (compatible; X)", { platform: '"Chrome OS"' }).os).toBe("ChromeOS");
    expect(parseUserAgent("Mozilla/5.0 (compatible; X)", { platform: '"Plan 9"' }).os).toBe("Other");
  });

  it("lets Sec-CH-UA-Mobile mark an otherwise desktop-looking agent as mobile", () => {
    expect(parseUserAgent(CHROME_WIN, { mobile: "?1" }).device).toBe("mobile");
  });

  it("never throws on junk", () => {
    expect(parseUserAgent("", {})).toEqual({ device: "desktop", browser: "Other", os: "Other" });
    expect(parseUserAgent(null, {})).toEqual({ device: "desktop", browser: "Other", os: "Other" });
    expect(parseUserAgent("x".repeat(5000), {}).browser).toBe("Other");
  });
});

describe("isBot", () => {
  const BOTS = [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Chrome-Lighthouse",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
    "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
    "Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)",
    "Mozilla/5.0 (compatible; Pingdom.com_bot_version_1.4_(http://www.pingdom.com/))",
    "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Google-InspectionTool/1.0",
    "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
    "curl/8.5.0",
    "python-requests/2.31.0",
    "Go-http-client/2.0",
    "Wget/1.21.4",
    "node-fetch/1.0 (+https://github.com/bitinn/node-fetch)",
    "okhttp/4.12.0",
    "Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230901.001)",
    "",
    "Mozilla",
  ];
  it.each(BOTS)("flags %s", (ua) => {
    expect(isBot(ua)).toBe(true);
  });

  it("treats a missing user agent as a bot", () => {
    expect(isBot(undefined)).toBe(true);
    expect(isBot(null)).toBe(true);
  });

  it("does not flag the Cubot phone brand", () => {
    expect(isBot("Mozilla/5.0 (Linux; Android 11; CUBOT_X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36")).toBe(false);
  });
});

describe("screenBucket", () => {
  it.each([
    [1, "xs"], [479, "xs"], [480, "sm"], [767, "sm"], [768, "md"], [1023, "md"], [1024, "lg"], [1439, "lg"], [1440, "xl"], [3840, "xl"],
  ])("%i px is %s", (w, bucket) => expect(screenBucket(w)).toBe(bucket));
  it("rejects nonsense", () => {
    for (const w of [0, -5, NaN, Infinity, 50_000, null, undefined]) expect(screenBucket(w as number)).toBeNull();
  });
});
