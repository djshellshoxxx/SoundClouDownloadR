/** Safe DOM helpers: text is always set via textContent, never innerHTML. */

export function $<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Missing element #${id}`);
  return e as T;
}

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false) continue;
    if (/^on/i.test(k) || k === 'style' || k === 'srcdoc') continue; // no inline handlers or styles
    e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c) e.append(c);
  return e;
}

/** https only, no credentials. Returns the normalized href or null. */
export function safeHttpsHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** Canonical https://soundcloud.com URL only (no credentials, no custom port, no subdomains). */
export function safeSoundCloudHref(url: string | null | undefined): string | null {
  const href = safeHttpsHref(url);
  if (!href) return null;
  const u = new URL(href);
  return u.hostname === 'soundcloud.com' && u.port === '' ? u.href : null;
}

/** External link: noopener, no referrer, host shown so the destination is visible. */
export function externalLink(url: string, label: string): HTMLElement {
  const href = safeHttpsHref(url);
  if (!href) return h('span', {}, label, ' (link withheld: not a safe https address)');
  const host = new URL(href).hostname;
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label, h('span', { class: 'host' }, ` (${host}, opens in a new tab)`));
}

export function clear(e: Element): void {
  while (e.firstChild) e.removeChild(e.firstChild);
}

/** Save bytes/text to the user's device and revoke the object URL afterwards. */
export function saveBlob(data: BlobPart, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(sec: number | null): string {
  if (sec === null) return 'unknown';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
