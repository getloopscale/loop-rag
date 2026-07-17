/**
 * OKF path normalization — the zip-slip / directory-traversal defense for M26.
 *
 * A wiki page's `path` frontmatter drives where it lands in the virtual tree AND in an
 * exported OKF bundle (a `.tar.gz` a consumer extracts). An untrusted `path` (`../../etc`,
 * absolute, drive-letter) MUST NOT escape the bundle root. This normalizes ANY input into a
 * safe RELATIVE path: backslashes → `/`, drive letters stripped, control chars removed, and
 * `.`/`..` resolved by POPPING (a `..` can never go below the root — worst case is empty).
 * Applied at BOTH write (frontmatter parse) and export (tar entry) — defense in depth.
 */
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const DRIVE = /^[a-zA-Z]:/;

export function normalizeOkfPath(raw: string): string {
  if (typeof raw !== 'string' || raw === '') return '';
  const cleaned = raw.replace(CONTROL, '').replace(/\\/g, '/').replace(DRIVE, '');
  const out: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      out.pop(); // pop, but never below the root
      continue;
    }
    out.push(seg);
  }
  return out.join('/');
}
