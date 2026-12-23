import { describe, expect, it } from "vitest";
import { EXPORT_MAX_ROWS } from "../src/analytics/export.ts";
import { toCsv } from "../src/exports/csv.ts";
import { D1, D3, insertSession, seedFixture } from "./analytics-query-fixture.ts";
import { harness } from "./ops-harness.ts";

const BOM = "﻿";
const range = `from=${D1}&to=${D3}`;

/** Reads the body as bytes: `Response.text()` would silently drop the byte order mark we want to check. */
async function csv(h: ReturnType<typeof harness>, query: string, as?: string) {
  const res = await h.call("GET", `/api/admin/analytics/export?${query}`, as ? { as } : {});
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (res.status === 200) expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return { res, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
}

describe("CSV export", () => {
  it("summary: exact bytes (BOM, CRLF, percentages 0-100 with a (%) header, seconds, decimal money)", async () => {
    const h = seedFixture(harness());
    const { res, text } = await csv(h, `report=summary&format=csv&${range}&by=day`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="analytics-summary-${D1}_to_${D3}.csv"`);
    expect(res.headers.get("x-export-truncated")).toBeNull();
    expect(res.headers.get("x-analytics-sampled")).toBe("1");
    expect(text).toBe(
      BOM +
        "Period,Visitors,Sessions,Page views,Bounce rate (%),Avg. time on site (s),Pages per session,Add to cart rate (%),Checkout rate (%),Conversion rate (%),Orders,Revenue (USD)\r\n" +
        "2026-10-31,4,4,7,50.00,26.3,1.75,50.00,25.00,25.00,1,120.00\r\n" + // 26250 ms = 26.25 s
        "2026-11-01,6,7,9,71.43,24.3,1.29,14.29,0.00,0.00,0,0.00\r\n" +
        "2026-11-02,4,4,8,50.00,37.5,2.00,25.00,25.00,0.00,0,0.00\r\n",
    );
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).not.toMatch(/^#/); // no header comment
  });

  it("summary with a comparison adds the previous-period columns", async () => {
    const h = seedFixture(harness());
    const { text } = await csv(h, `report=summary&from=2026-11-01&to=2026-11-02&by=day&compare=previous`);
    const lines = text.slice(1).split("\r\n");
    expect(lines[0]).toBe(
      "Period,Visitors,Sessions,Page views,Bounce rate (%),Avg. time on site (s),Pages per session,Add to cart rate (%),Checkout rate (%),Conversion rate (%),Orders,Revenue (USD)," +
        "Previous period,Previous visitors,Previous sessions,Previous conversion rate (%),Previous orders,Previous revenue (USD)",
    );
    expect(lines[1]).toMatch(/^2026-11-01,6,7,.*,2026-10-30,0,0,,0,0\.00$/); // nothing on 30 Oct: counts 0, rate blank
    expect(lines[2]).toMatch(/,2026-10-31,4,4,25\.00,1,120\.00$/);
  });

  it("breakdown: exact bytes for countries, names and codes, file name from the dimension", async () => {
    const h = seedFixture(harness());
    const { res, text } = await csv(h, `report=breakdown&dim=country&${range}`);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="analytics-countries-${D1}_to_${D3}.csv"`);
    expect(text).toBe(
      BOM +
        "Country,Key,Sessions,Visitors,Page views,Bounce rate (%),Avg. time on site (s),Conversion rate (%),Orders,Revenue (USD),Share of sessions (%)\r\n" +
        "United States,US,8,8,12,75.00,29.4,12.50,1,120.00,53.33\r\n" +
        "Australia,AU,7,6,12,42.86,27.1,0.00,0,0.00,46.67\r\n",
    );
  });

  it("breakdown honours sort, search and filters; visitors are blank when unavailable", async () => {
    const h = seedFixture(harness());
    expect((await csv(h, `report=breakdown&dim=country&${range}&sort=label&dir=asc`)).text.split("\r\n")[1]).toMatch(/^Australia,AU,/);
    expect((await csv(h, `report=breakdown&dim=country&${range}&q=unit`)).text.split("\r\n")).toHaveLength(3);
    const ch = (await csv(h, `report=breakdown&dim=channel&${range}`)).text.split("\r\n");
    expect(ch[0]!.startsWith(BOM + "Channel,Key,Sessions,Visitors")).toBe(true);
    expect(ch[1]).toBe("Direct,direct,5,,7,60.00,16.0,0.00,0,0.00,33.33"); // 5 visits (s01 s05 s06 s09 s11): 3 bounce, 7 page views, 80 s engaged; visitors blank
    const filtered = (await csv(h, `report=breakdown&dim=country&${range}&channel=direct`)).text.split("\r\n");
    expect(filtered[1]).toMatch(/^Australia,AU,5,,/);
  });

  it("pages and exit pages use the page columns", async () => {
    const h = seedFixture(harness());
    const p = (await csv(h, `report=pages&${range}`)).text;
    expect(p.split("\r\n").slice(0, 3)).toEqual([BOM + "Page,Views,Sessions,Entrances,Exits,Exit rate (%),Share of sessions (%)", "/,12,12,12,9,75.00,80.00", "/products/a,4,4,2,1,25.00,26.67"]);
    const e = await csv(h, `report=pages&dim=exit&${range}`);
    expect(e.res.headers.get("content-disposition")).toContain("analytics-exit-pages-");
    expect(e.text.split("\r\n")[1]).toBe("/,12,12,12,9,75.00,60.00");
    // report=breakdown with dim=page is the same report.
    expect((await csv(h, `report=breakdown&dim=page&${range}`)).text).toBe(p);
  });

  it("funnel", async () => {
    const h = seedFixture(harness());
    const { res, text } = await csv(h, `report=funnel&${range}`);
    expect(res.headers.get("content-disposition")).toContain(`analytics-funnel-${D1}_to_${D3}.csv`);
    expect(text).toBe(
      BOM +
        "Step,Sessions,Step rate (%),Share of all sessions (%),Previous period sessions\r\n" +
        "Sessions,15,100.00,100.00,\r\n" +
        "Viewed a product,6,40.00,40.00,\r\n" +
        "Added to cart,4,66.67,26.67,\r\n" +
        "Started checkout,2,50.00,13.33,\r\n" +
        "Ordered,1,50.00,6.67,\r\n",
    );
  });

  it("sessions: one row per stored visit, UTC timestamps, the visit's own currency", async () => {
    const h = seedFixture(harness());
    const { res, text } = await csv(h, `report=sessions&${range}`);
    expect(res.headers.get("content-disposition")).toContain("analytics-sessions-");
    const lines = text.split("\r\n");
    expect(lines).toHaveLength(14); // header + 12 + trailing blank
    expect(lines[0]).toBe(BOM + "Session ID,Started (UTC),Country,Region,Device,Browser,Operating system,Channel,Source,Page views,Time on site (s),Entry page,Exit page,Order ID,Revenue,Revenue currency");
    expect(lines[1]).toBe("s12,2026-11-02T20:00:12.000Z,US,CA,desktop,Chrome,Windows,referral,reddit.com,1,0.0,/,/,,,");
    const s03 = lines.find((l) => l.startsWith("s03,"))!;
    expect(s03).toBe("s03,2026-10-31T11:00:03.000Z,US,CA,desktop,Chrome,Windows,paid,google,2,30.0,/products/a,/checkout,o1,120.00,USD");
  });

  it("is formula-safe and quotes commas, quotes and newlines", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE brands SET timezone = 'Australia/Sydney'");
    insertSession(h, { id: "f1", day: D1, hour: 1, v: "v1", source: '=HYPERLINK("http://evil.example","x")', campaign: "-2+3", entry: "/a,b", pages: ["/a,b"], pv: 1, eng: 0, country: "@US" });
    insertSession(h, { id: "f2", day: D1, hour: 2, v: "v2", source: "+cmd|' /C calc'!A0", campaign: "ok", entry: "/\nnewline", pages: ["/"], pv: 1, eng: 0 });
    const src = (await csv(h, `report=breakdown&dim=source&${range}`)).text.split("\r\n");
    expect(src).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")","'=HYPERLINK(""http://evil.example"",""x"")",1,,1,100.00,0.0,0.00,0,0.00,50.00`);
    expect(src.some((l) => l.startsWith(`'+cmd|`))).toBe(true);
    expect((await csv(h, `report=breakdown&dim=campaign&${range}`)).text).toContain("'-2+3,'-2+3,"); // not a number: neutralised
    expect((await csv(h, `report=breakdown&dim=country&${range}`)).text).toContain(",'@US,"); // the key column (a code that is not a name stays as is)
    expect((await csv(h, `report=breakdown&dim=landing&${range}`)).text).toContain('"/a,b"');
    expect((await csv(h, `report=breakdown&dim=landing&${range}`)).text).toContain('"/\nnewline"');
    // A plain number is never prefixed: this is the escaping layer's own rule, here for a negative amount.
    expect(toCsv(["a"], [["-5.00"], ["=1+1"]])).toBe("a\r\n-5.00\r\n'=1+1\r\n");
  });

  it("file names are ASCII for every report and dimension", async () => {
    const h = seedFixture(harness());
    const names: string[] = [];
    for (const q of ["report=summary", "report=funnel", "report=sessions", "report=pages", ...["country", "region", "device", "browser", "os", "channel", "source", "campaign", "landing", "page", "exit"].map((d) => `report=breakdown&dim=${d}`)]) {
      const res = await h.call("GET", `/api/admin/analytics/export?${q}&${range}`);
      names.push(/filename="([^"]+)"/.exec(res.headers.get("content-disposition")!)![1]!);
    }
    for (const n of names) expect(n).toMatch(/^analytics-[a-z-]+-2026-10-31_to_2026-11-02\.csv$/);
    expect(new Set(names).size).toBe(names.length - 1); // breakdown page and report=pages share a name
  });

  it("caps at 50,000 rows and says so in x-export-truncated", async () => {
    const h = harness();
    h.db.raw.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${EXPORT_MAX_ROWS + 1}) ` +
        `INSERT INTO an_sessions (id, visitor_hash, day, hour, started_at, last_seen_at, entry_path, exit_path) SELECT 's' || i, 'v' || i, '${D1}', 1, i, i, '/p' || i, '/p' || i FROM n`,
    );
    const landing = await csv(h, `report=breakdown&dim=landing&${range}`);
    expect(landing.res.headers.get("x-export-truncated")).toBe(String(EXPORT_MAX_ROWS));
    expect(landing.text.split("\r\n")).toHaveLength(EXPORT_MAX_ROWS + 2); // header + rows + trailing blank
    const sessions = await csv(h, `report=sessions&${range}`);
    expect(sessions.res.headers.get("x-export-truncated")).toBe(String(EXPORT_MAX_ROWS));
    expect(sessions.text.split("\r\n")).toHaveLength(EXPORT_MAX_ROWS + 2);
    // Exactly at the cap: not truncated.
    h.db.raw.exec("DELETE FROM an_sessions WHERE id = 's50001'");
    expect((await csv(h, `report=sessions&${range}`)).res.headers.get("x-export-truncated")).toBeNull();
  }, 60_000);

  it("is audited, and a staff member may export", async () => {
    const h = seedFixture(harness());
    const { res } = await csv(h, `report=breakdown&dim=device&${range}&country=US`, "staff@example.com");
    expect(res.status).toBe(200);
    const audit = h.rows("SELECT actor, action, diff_json FROM audit_log WHERE action = 'analytics.export'");
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe("staff@example.com");
    expect(JSON.parse(audit[0].diff_json)).toMatchObject({ report: "breakdown", dim: "device", from: D1, to: D3, filters: { country: "US" }, rows: 3, truncated: false });
  });
});
