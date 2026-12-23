import { describe, expect, it } from "vitest";
import { classifyTraffic, cleanUtm, hostKind, referrerHostOf, type ClassifyInput } from "../src/analytics/channel.ts";

const own = ["shop.example.test"];
const c = (i: ClassifyInput) => classifyTraffic({ ownHosts: own, ...i });

describe("channel rules (docs/notes/analytics-plan.md section 2)", () => {
  it("no referrer and no tags is direct", () => {
    expect(c({})).toEqual({ channel: "direct", source: null, medium: null, campaign: null, referrerHost: null });
    expect(c({ referrer: "" }).channel).toBe("direct");
  });

  it("an unrelated host is a referral and the host is the source", () => {
    expect(c({ referrer: "https://www.somebloggers.example/post/1?x=1#y" })).toEqual({ channel: "referral", source: "somebloggers.example", medium: "referral", campaign: null, referrerHost: "somebloggers.example" });
  });

  it("the store's own host is not a new source (also with www and subdomains)", () => {
    for (const r of ["https://shop.example.test/products/x", "https://www.shop.example.test/", "https://admin.shop.example.test/", "http://SHOP.example.test:8787/a"]) {
      expect(c({ referrer: r })).toEqual({ channel: "direct", source: null, medium: null, campaign: null, referrerHost: null });
    }
    // a lookalike host is not the store
    expect(c({ referrer: "https://evilshop.example.test/" }).channel).toBe("referral");
  });

  it.each([
    ["https://www.google.com/", "organic_search", "google.com"],
    ["https://www.google.com.au/search?q=x", "organic_search", "google.com.au"],
    ["https://www.google.co.uk/", "organic_search", "google.co.uk"],
    ["https://www.bing.com/", "organic_search", "bing.com"],
    ["https://duckduckgo.com/", "organic_search", "duckduckgo.com"],
    ["https://search.yahoo.com/", "organic_search", "search.yahoo.com"],
    ["https://www.ecosia.org/", "organic_search", "ecosia.org"],
    ["https://search.brave.com/", "organic_search", "search.brave.com"],
    ["https://www.baidu.com/", "organic_search", "baidu.com"],
    ["https://l.facebook.com/l.php?u=x", "social", "l.facebook.com"],
    ["https://m.facebook.com/", "social", "m.facebook.com"],
    ["https://l.instagram.com/", "social", "l.instagram.com"],
    ["https://t.co/abc", "social", "t.co"],
    ["https://twitter.com/", "social", "twitter.com"],
    ["https://x.com/", "social", "x.com"],
    ["https://www.tiktok.com/", "social", "tiktok.com"],
    ["https://www.youtube.com/watch", "social", "youtube.com"],
    ["https://au.pinterest.com/pin/1", "social", "au.pinterest.com"],
    ["https://www.pinterest.co.uk/", "social", "pinterest.co.uk"],
    ["https://old.reddit.com/r/x", "social", "old.reddit.com"],
    ["https://www.linkedin.com/", "social", "linkedin.com"],
  ])("referrer %s is %s", (referrer, channel, source) => {
    const r = c({ referrer });
    expect(r.channel).toBe(channel);
    expect(r.source).toBe(source);
    expect(r.referrerHost).toBe(source);
  });

  it("paid: utm_medium cpc, ppc and paid*", () => {
    for (const m of ["cpc", "ppc", "paid", "paid_social", "paidsearch", "CPC", "Paid-Social"]) {
      expect(c({ utm_source: "google", utm_medium: m }).channel).toBe("paid");
    }
    expect(c({ utm_source: "partnerx", utm_medium: "cpm" }).channel).toBe("other");
  });

  it("paid: a click id wins even over a social or search referrer", () => {
    expect(c({ gclid: "1", referrer: "https://www.google.com/" })).toMatchObject({ channel: "paid", source: "google.com", medium: "cpc" });
    expect(c({ fbclid: "1", referrer: "https://l.facebook.com/" })).toMatchObject({ channel: "paid", source: "l.facebook.com" });
    expect(c({ gclid: "1" })).toMatchObject({ channel: "paid", source: "google", medium: "cpc" });
    expect(c({ fbclid: "1" })).toMatchObject({ channel: "paid", source: "facebook" });
    expect(c({ gclid: "", fbclid: undefined }).channel).toBe("direct");
  });

  it("utm_source beats the referrer host for the source name", () => {
    expect(c({ utm_source: "Spring-Promo", utm_medium: "cpc", referrer: "https://www.google.com/" })).toMatchObject({ channel: "paid", source: "spring-promo", medium: "cpc" });
  });

  it("email", () => {
    expect(c({ utm_medium: "email", utm_source: "klaviyo", utm_campaign: "Welcome" })).toEqual({ channel: "email", source: "klaviyo", medium: "email", campaign: "Welcome", referrerHost: null });
    expect(c({ utm_medium: "E-mail" }).channel).toBe("email");
    expect(c({ utm_source: "newsletter" }).channel).toBe("email");
    expect(c({ utm_medium: "email", referrer: "https://www.google.com/" }).channel).toBe("email");
  });

  it("social from utm tags", () => {
    expect(c({ utm_medium: "social", utm_source: "someapp" }).channel).toBe("social");
    expect(c({ utm_source: "facebook" })).toMatchObject({ channel: "social", source: "facebook", medium: "social" });
    expect(c({ utm_source: "IG" }).channel).toBe("social");
    expect(c({ utm_source: "l.facebook.com" }).channel).toBe("social");
  });

  it("organic search from utm_medium organic", () => {
    expect(c({ utm_medium: "organic", utm_source: "google" })).toMatchObject({ channel: "organic_search", source: "google" });
  });

  it("a tagged link that matches no rule is other, not guessed", () => {
    expect(c({ utm_source: "partnerx", utm_medium: "affiliate" })).toMatchObject({ channel: "other", source: "partnerx", medium: "affiliate" });
    // a bare search-engine source name is not claimed as organic
    expect(c({ utm_source: "google" }).channel).toBe("other");
  });

  it("a campaign-only tag lets the referrer decide", () => {
    expect(c({ utm_campaign: "summer", referrer: "https://www.google.com/" })).toMatchObject({ channel: "organic_search", campaign: "summer" });
    expect(c({ utm_campaign: "summer" })).toMatchObject({ channel: "other", campaign: "summer" });
  });

  it("an own-host referrer does not stop UTM attribution", () => {
    expect(c({ referrer: "https://shop.example.test/", utm_medium: "email", utm_source: "x" })).toMatchObject({ channel: "email", referrerHost: null });
  });

  it("utm values are trimmed, stripped of control characters and cut to 80 characters", () => {
    const long = "a".repeat(200);
    expect(c({ utm_source: long, utm_medium: "referral", utm_campaign: long }).campaign).toHaveLength(80);
    expect(c({ utm_source: long, utm_medium: "referral" }).source).toHaveLength(80);
    expect(cleanUtm("  hi\u0000\n there  ")).toBe("hi there");
    expect(cleanUtm("   ")).toBeNull();
    expect(cleanUtm(5)).toBeNull();
  });
});

describe("referrerHostOf", () => {
  it("keeps only the host", () => {
    expect(referrerHostOf("https://User:pw@WWW.Example.COM:8443/a/b?token=1#x")).toBe("example.com");
  });
  it("ignores anything that is not an http(s) page", () => {
    for (const r of ["", null, undefined, "android-app://com.google.android.gm", "about:blank", "not a url", "javascript:alert(1)", "https://" + "a".repeat(3000)]) {
      expect(referrerHostOf(r)).toBeNull();
    }
  });
});

describe("hostKind", () => {
  it("does not mistake lookalikes for a platform", () => {
    expect(hostKind("notfacebook.com")).toBeNull();
    expect(hostKind("googleplex.example")).toBeNull();
    expect(hostKind("example.com")).toBeNull();
  });
});
