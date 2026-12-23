import { describe, expect, it } from "vitest";
import { cleanPhone, cleanText, cleanZip, countryDisplayName, expandProvince, foldAccents, hasProvinceTable, lookupCountry, orderDate } from "../src/dsers/normalize.ts";

describe("expandProvince", () => {
  const cases: [string, string, string, boolean][] = [
    // country, input, expected, changed
    ["AU", "NSW", "New South Wales", true], ["AU", "nsw", "New South Wales", true], ["AU", "N.S.W.", "New South Wales", true],
    ["AU", "New South Wales", "New South Wales", false], ["AU", "new south wales", "New South Wales", true], ["AU", "VIC", "Victoria", true],
    ["AU", "Qld", "Queensland", true], ["AU", "SA", "South Australia", true], ["AU", "wa", "Western Australia", true], ["AU", "TAS", "Tasmania", true],
    ["AU", "ACT", "Australian Capital Territory", true], ["AU", "A.C.T.", "Australian Capital Territory", true], ["AU", "NT", "Northern Territory", true],
    ["AU", " Victoria ", "Victoria", false], ["AU", "Atlantis", "Atlantis", false],
    ["US", "CA", "California", true], ["US", "ca", "California", true], ["US", "Calif.", "California", true], ["US", "NY", "New York", true],
    ["US", "new  york", "New York", true], ["US", "TX", "Texas", true], ["US", "Tex", "Texas", true], ["US", "DC", "District of Columbia", true],
    ["US", "D.C.", "District of Columbia", true], ["US", "Washington DC", "District of Columbia", true], ["US", "WA", "Washington", true],
    ["US", "Washington", "Washington", false], ["US", "wv", "West Virginia", true], ["US", "N. Dakota", "N. Dakota", false], ["US", "Hawaii", "Hawaii", false],
    ["US", "HI", "Hawaii", true], ["US", "Florida", "Florida", false], ["US", "Fla", "Florida", true],
    ["CA", "ON", "Ontario", true], ["CA", "on", "Ontario", true], ["CA", "QC", "Quebec", true], ["CA", "Québec", "Quebec", true], ["CA", "Que.", "Quebec", true],
    ["CA", "BC", "British Columbia", true], ["CA", "NL", "Newfoundland and Labrador", true], ["CA", "Newfoundland", "Newfoundland and Labrador", true],
    ["CA", "PEI", "Prince Edward Island", true], ["CA", "P.E.", "Prince Edward Island", true], ["CA", "NT", "Northwest Territories", true], ["CA", "Yukon Territory", "Yukon", true],
    ["CA", "YT", "Yukon", true], ["CA", "NU", "Nunavut", true],
    // the same code means different things per country
    ["AU", "WA", "Western Australia", true], ["CA", "NS", "Nova Scotia", true], ["AU", "NS", "NS", false],
    // other countries are left as stored
    ["NZ", "Auckland", "Auckland", false], ["NZ", "AKL", "AKL", false], ["GB", "England", "England", false], ["DE", "  Bayern ", "Bayern", false],
    ["", "NSW", "NSW", false],
  ];
  it.each(cases)("%s %j -> %j (changed %s)", (country, input, expected, changed) => {
    expect(expandProvince(country, input)).toEqual({ value: expected, changed });
  });
  it("handles blanks and null", () => {
    expect(expandProvince("US", "")).toEqual({ value: "", changed: false });
    expect(expandProvince("US", null)).toEqual({ value: "", changed: false });
    expect(expandProvince(null, "NSW")).toEqual({ value: "NSW", changed: false });
  });
  it("knows which countries have a table", () => {
    expect(["AU", "us", "Ca"].map(hasProvinceTable)).toEqual([true, true, true]);
    expect(["NZ", "GB", "", null].map(hasProvinceTable)).toEqual([false, false, false, false]);
  });
});

describe("cleanText", () => {
  const cases: [string, string][] = [
    ["12 Smith St", "12 Smith St"], ["  12   Smith \t St  ", "12 Smith St"], ["5/12 George St", "5/12 George St"], ["12-14 George St.", "12-14 George St."],
    ["Flat 3, 10 Main Rd", "Flat 3, 10 Main Rd"], ["José Núñez", "Jose Nunez"], ["Zürich", "Zurich"], ["Straße 5", "Strasse 5"], ["Søren Ærø", "Soren AEro"],
    ["Łódź", "Lodz"], ["Dvořák", "Dvorak"], ["Smith & Sons", "Smith and Sons"], ["Smith&Sons", "Smith and Sons"], ["O'Brien", "OBrien"], ["O’Brien", "OBrien"],
    ["Apt #4", "Apt 4"], ["Unit 5 (rear)", "Unit 5 rear"], ["Unit 5;Level 2", "Unit 5 Level 2"], ["Name@home", "Namehome"], ["A_B", "A B"],
    ["Price $5!", "Price 5"], ["“Quoted”", "Quoted"], ["a–b", "a-b"], ["a—b", "a-b"], ["Ｔｏｋｙｏ", "Tokyo"], ["Tokyo 東京", "Tokyo"], ["東京", ""], ["", ""],
    ["   ", ""], ["😀 Home", "Home"], ["Line1\nLine2", "Line1 Line2"], ["x\u0000y", "xy"], ["No. 5 + 6", "No. 5 6"],
  ];
  it.each(cases)("%j -> %j", (input, expected) => {
    expect(cleanText(input).value).toBe(expected);
  });
  it("is idempotent", () => {
    for (const [input] of cases) {
      const once = cleanText(input).value;
      expect(cleanText(once).value).toBe(once);
      expect(cleanText(once).changed).toBe(false);
    }
  });
  it("only counts real changes: extra whitespace alone is not a change", () => {
    expect(cleanText("  12   Smith St ")).toEqual({ value: "12 Smith St", changed: false, lossy: false });
  });
  it("accent folding is a change but not a loss; dropped characters are a loss", () => {
    expect(cleanText("Zürich")).toEqual({ value: "Zurich", changed: true, lossy: false });
    expect(cleanText("O'Brien")).toEqual({ value: "OBrien", changed: true, lossy: true });
    expect(cleanText("Smith & Sons").lossy).toBe(false);
    expect(cleanText("東京")).toEqual({ value: "", changed: true, lossy: true });
  });
  it("cuts to 200 characters and says so", () => {
    const r = cleanText("a".repeat(250));
    expect(r.value).toHaveLength(200);
    expect(r).toMatchObject({ changed: true, lossy: true });
    expect(cleanText("a".repeat(200)).lossy).toBe(false);
  });
  it("handles null and undefined", () => {
    expect(cleanText(null).value).toBe("");
    expect(cleanText(undefined).value).toBe("");
  });
  it("foldAccents leaves plain text alone", () => {
    expect(foldAccents("Plain 123")).toBe("Plain 123");
    expect(foldAccents("Crème Brûlée")).toBe("Creme Brulee");
  });
});

describe("cleanPhone", () => {
  const cases: [string, string][] = [
    ["+61400000000", "+61400000000"], ["+61 400 000 000", "+61400000000"], ["+61-400-000-000", "+61400000000"], ["(02) 9999 1234", "0299991234"],
    ["0400 000 000", "0400000000"], ["0061 400 000 000", "+61400000000"], ["001 415 555 2671", "+14155552671"], ["+44 (0)7700 900123", "+447700900123"],
    ["+1 (415) 555-2671", "+14155552671"], ["415.555.2671", "4155552671"], ["+61 400 000 000 ext 12", "+61400000000"], ["0299991234 x45", "0299991234"],
    ["tel: 0400 000 000", "0400000000"], ["+", ""], ["", ""], ["   ", ""], ["n/a", ""], ["04 00 00 00 00 +", "0400000000"], ["00", "00"],
  ];
  it.each(cases)("%j -> %j", (input, expected) => {
    expect(cleanPhone(input, "AU").value).toBe(expected);
  });
  it("never invents a country code", () => {
    expect(cleanPhone("0400 000 000", "AU").value).toBe("0400000000");
    expect(cleanPhone("0400 000 000", "US").value).toBe("0400000000");
    expect(cleanPhone("0400 000 000", null).value).toBe("0400000000");
  });
  it("flags what changed, and what was lost", () => {
    expect(cleanPhone("+61400000000")).toEqual({ value: "+61400000000", changed: false, lossy: false });
    expect(cleanPhone("+61 400 000 000")).toMatchObject({ changed: true, lossy: false });
    expect(cleanPhone("0061 400 000 000")).toMatchObject({ changed: true, lossy: false });
    expect(cleanPhone("+61 400 000 000 ext 12")).toMatchObject({ changed: true, lossy: true });
    expect(cleanPhone("call 0400000000")).toMatchObject({ changed: true, lossy: true });
  });
  it("handles null", () => {
    expect(cleanPhone(null, "AU").value).toBe("");
  });
});

describe("cleanZip", () => {
  const cases: [string, string][] = [
    ["2000", "2000"], ["90210-1234", "90210-1234"], ["k1a 0b1", "K1A 0B1"], ["K1A  0B1", "K1A 0B1"], ["SW1A 1AA", "SW1A 1AA"], [" 2000 ", "2000"], ["2000.", "2000"],
    ["D02 X285", "D02 X285"], ["75008 Paris", "75008 PARIS"], ["１２３４", "1234"], ["", ""], ["#2000", "2000"], ["a".repeat(30), "A".repeat(20)],
  ];
  it.each(cases)("%j -> %j", (input, expected) => {
    expect(cleanZip(input).value).toBe(expected);
  });
  it("flags changes", () => {
    expect(cleanZip("2000")).toEqual({ value: "2000", changed: false, lossy: false });
    expect(cleanZip("k1a 0b1")).toMatchObject({ changed: true, lossy: false });
    expect(cleanZip("2000.")).toMatchObject({ changed: true, lossy: true });
  });
});

describe("orderDate", () => {
  it.each([
    ["2026-12-10 03:14:15", "2026-12-10"], ["2026-12-10T03:14:15.000Z", "2026-12-10"], ["2026-12-10", "2026-12-10"], ["2026-12-10 23:59:59", "2026-12-10"],
    ["2026-02-30 00:00:00", ""], ["", ""], ["garbage", ""], ["2026-13-01 00:00:00", ""], [" 2026-01-01 00:00:00 ", "2026-01-01"],
  ])("%j -> %j", (input, expected) => {
    expect(orderDate(input)).toBe(expected);
  });
  it("uses the UTC date, not a local one", () => {
    expect(orderDate("2026-12-10T23:30:00-05:00")).toBe("2026-12-11");
  });
  it("handles null", () => {
    expect(orderDate(null)).toBe("");
  });
});

describe("countries", () => {
  it.each([
    ["US", "United States"], ["GB", "United Kingdom"], ["KR", "South Korea"], ["AU", "Australia"], ["NZ", "New Zealand"], ["CA", "Canada"], ["DE", "Germany"],
    ["us", "United States"], [" gb ", "United Kingdom"], ["HK", "Hong Kong"], ["TR", "Turkey"], ["CZ", "Czech Republic"], ["TT", "Trinidad and Tobago"],
    ["BA", "Bosnia and Herzegovina"], ["CI", "Cote d'Ivoire"], ["RU", "Russian Federation"], ["AE", "United Arab Emirates"],
  ])("%s -> %s", (code, name) => {
    expect(lookupCountry(code)).toEqual({ name, recognised: true });
    expect(countryDisplayName(code)).toBe(name);
  });
  it.each(["", "XX", "ZZ", "EU", "USA", "1", "U", null, undefined])("%j is not recognised and falls back to what was given", (code) => {
    const r = lookupCountry(code as string | null | undefined);
    expect(r.recognised).toBe(false);
    expect(r.name).toBe((code ?? "").toString().trim().toUpperCase().length === 2 ? (code as string).toUpperCase() : ((code ?? "") as string));
  });
  it("names are plain ASCII with no ampersand", () => {
    for (const code of ["CI", "TT", "BA", "AG", "KN", "ST", "RE", "CW", "AX", "BL", "MM", "PS", "CD", "CG"]) {
      expect(lookupCountry(code).name).toMatch(/^[A-Za-z0-9 .,'()-]+$/);
    }
  });
});
