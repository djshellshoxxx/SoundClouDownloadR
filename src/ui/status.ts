export type StatusKind = 'ready' | 'loading' | 'ok' | 'invalid' | 'unsupported' | 'private' | 'blocked' | 'error';

export function setStatus(el: HTMLElement, kind: StatusKind, text: string): void {
  el.className = `status status-${kind}`;
  el.textContent = text;
}
