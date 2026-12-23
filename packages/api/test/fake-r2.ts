// An in-memory R2 bucket with what digital downloads use: multipart uploads, ranged reads, delete. It keeps R2's rules that matter here: parts
// other than the last are the same size and at least 5 MiB, and an upload id only works for its own key.
interface Upload { key: string; parts: Map<number, Uint8Array> }

export class FakeR2 {
  objects = new Map<string, Uint8Array>();
  meta = new Map<string, Record<string, string>>();
  uploads = new Map<string, Upload>();
  aborted: string[] = [];
  failComplete = false;
  private n = 0;

  put(key: string, value: string, opts: { customMetadata?: Record<string, string> } = {}): void {
    this.objects.set(key, new TextEncoder().encode(value));
    this.meta.set(key, opts.customMetadata ?? {});
  }
  async head(key: string) {
    const b = this.objects.get(key);
    return b ? { key, size: b.byteLength, customMetadata: this.meta.get(key) ?? {} } : null;
  }
  /** Pages of 100, like a real list that holds back when metadata is asked for. */
  async list(o: { prefix?: string; delimiter?: string; cursor?: string; include?: string[] } = {}) {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(o.prefix ?? "") && (!o.cursor || k > o.cursor)).sort();
    const page = all.slice(0, 100);
    const cut = (k: string) => (o.delimiter ? k.indexOf(o.delimiter, (o.prefix ?? "").length) : -1);
    return {
      objects: page.filter((k) => cut(k) < 0).map((k) => ({ key: k, size: this.objects.get(k)!.byteLength, ...(o.include?.includes("customMetadata") ? { customMetadata: this.meta.get(k) ?? {} } : {}) })),
      delimitedPrefixes: [...new Set(page.filter((k) => cut(k) >= 0).map((k) => k.slice(0, cut(k) + 1)))],
      truncated: all.length > page.length,
      cursor: page[page.length - 1],
    };
  }
  async createMultipartUpload(key: string) {
    const uploadId = `up_${++this.n}`;
    this.uploads.set(uploadId, { key, parts: new Map() });
    return this.resumeMultipartUpload(key, uploadId);
  }
  resumeMultipartUpload(key: string, uploadId: string) {
    const find = (): Upload => {
      const u = this.uploads.get(uploadId);
      if (!u || u.key !== key) throw new Error("NoSuchUpload (10024)");
      return u;
    };
    return {
      key,
      uploadId,
      uploadPart: async (partNumber: number, value: ReadableStream | Uint8Array) => {
        const u = find();
        const bytes = new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
        u.parts.set(partNumber, bytes);
        return { partNumber, etag: `part-${partNumber}-${bytes.byteLength}` };
      },
      complete: async (parts: { partNumber: number; etag: string }[]) => {
        const u = find();
        if (this.failComplete) throw new Error("internal error (10001)");
        const got = parts.map((p) => {
          const b = u.parts.get(p.partNumber);
          if (!b || p.etag !== `part-${p.partNumber}-${b.byteLength}`) throw new Error("InvalidPart (10025)");
          return b;
        });
        got.slice(0, -1).forEach((b) => { if (b.byteLength < 5 * 1024 * 1024 || b.byteLength !== got[0]!.byteLength) throw new Error("EntityTooSmall (10011)"); });
        const all = new Uint8Array(got.reduce((n, b) => n + b.byteLength, 0));
        let at = 0;
        for (const b of got) { all.set(b, at); at += b.byteLength; }
        this.objects.set(key, all);
        this.uploads.delete(uploadId);
        return { key, size: all.byteLength, httpEtag: `"${uploadId}-${got.length}"` };
      },
      abort: async () => {
        find();
        this.uploads.delete(uploadId);
        this.aborted.push(uploadId);
      },
    };
  }
  async get(key: string, opts: { range?: { offset: number; length: number } } = {}) {
    const all = this.objects.get(key);
    if (!all) return null;
    const bytes = opts.range ? all.slice(opts.range.offset, opts.range.offset + opts.range.length) : all;
    return { key, size: all.byteLength, body: new Response(bytes as BodyInit).body!, text: async () => new TextDecoder().decode(bytes) };
  }
  async delete(keys: string | string[]): Promise<void> {
    for (const k of [keys].flat()) this.objects.delete(k);
  }
}
