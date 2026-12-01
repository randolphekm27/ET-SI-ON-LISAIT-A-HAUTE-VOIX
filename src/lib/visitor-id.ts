import { fetchApiJson } from './api';

const VISITOR_STORAGE_KEY = 'ucaep_public_visitor_id';
let memoryFallbackVisitorId: string | null = null;

function createRandomVisitorId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getOrCreatePublicVisitorId(): string {
  if (typeof window === 'undefined') return 'ssr-visitor';
  try {
    const existing = window.localStorage.getItem(VISITOR_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{12,80}$/.test(existing)) {
      return existing;
    }
    const created = createRandomVisitorId();
    window.localStorage.setItem(VISITOR_STORAGE_KEY, created);
    return created;
  } catch {
    if (!memoryFallbackVisitorId) {
      memoryFallbackVisitorId = createRandomVisitorId();
    }
    return memoryFallbackVisitorId;
  }
}

export function getPublicVisitorHeaders(
  extra?: HeadersInit,
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        merged[k] = v;
      });
    } else if (Array.isArray(extra)) {
      for (const [k, v] of extra) merged[k] = v;
    } else {
      Object.assign(merged, extra);
    }
  }
  merged['X-UCAEP-Visitor-Id'] = getOrCreatePublicVisitorId();
  return merged;
}

export function fetchPublicVideoApi<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  return fetchApiJson<T>(url, {
    credentials: 'include',
    ...options,
    headers: getPublicVisitorHeaders(options?.headers),
  });
}
