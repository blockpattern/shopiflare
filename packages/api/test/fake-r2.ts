// An in-memory R2 bucket with what digital downloads use: multipart uploads, ranged reads, delete. It keeps R2's rules that matter here: parts
// other than the last are the same size and at least 5 MiB, and an upload id only works for its own key.
interface Upload { key: string; parts: Map<number, Uint8Array> }

export class FakeR2 {
  objects = new Map<string, Uint8Array>();
  uploads = new Map<string, Upload>();
  aborted: string[] = [];
  failComplete = false;
  private n = 0;

  put(key: string, value: string): void {
    this.objects.set(key, new TextEncoder().encode(value));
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
    return { key, size: all.byteLength, body: new Response(bytes as BodyInit).body! };
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}
