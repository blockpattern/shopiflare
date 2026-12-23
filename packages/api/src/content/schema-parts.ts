import { z } from "zod";

// The small pieces the content schemas share.

/** A site-relative path (`/collections/all`), an `https://` URL, a `mailto:` link or a `tel:` number. Nothing else (no `javascript:`, no `//host`). */
export const SafeUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((u) => (u.startsWith("/") && !u.startsWith("//") && !u.includes("\\")) || /^https:\/\/[^\s]+$/i.test(u) || /^mailto:[^\s]+$/i.test(u) || /^tel:\+?[0-9][0-9 ()-]{4,28}$/i.test(u), "must be a site path, an https:// URL, a mailto: link or a tel: number");

export const Text = (max: number) => z.string().trim().max(max);
export const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);

export const MediaSchema = z.object({
  r2Key: z.string().trim().min(1).max(300).nullable().default(null),
  externalUrl: z.string().trim().max(500).regex(/^https:\/\//i).nullable().default(null),
  alt: Text(200).default(""),
});

export const SectionId = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
