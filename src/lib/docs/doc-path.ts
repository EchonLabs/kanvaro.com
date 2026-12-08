import path from 'path';

export const DOCS_PATH = path.join(process.cwd(), 'docs');

/**
 * A doc slug: lowercase segments of letters, digits and hyphens, optionally
 * nested with "/" (existing docs use slugs such as `operations/deployment`).
 * No "." anywhere, so no "..", no hidden files and no extension tricks.
 */
const SLUG_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * F20: the docs admin routes built `docs/<slug>.md` from the raw slug, so a
 * slug like `..%2Ffile` read, overwrote or deleted `.md` files outside the
 * docs folder. Returns the file path for a valid slug, or null.
 *
 * The pattern alone already rules out traversal; the resolved-path check is a
 * second line of defence in case the pattern is ever loosened.
 */
export function docFilePath(slug: unknown): string | null {
  if (typeof slug !== 'string' || slug.length > 200 || !SLUG_PATTERN.test(slug)) return null;
  const resolved = path.resolve(DOCS_PATH, `${slug}.md`);
  const root = path.resolve(DOCS_PATH) + path.sep;
  return resolved.startsWith(root) ? resolved : null;
}
