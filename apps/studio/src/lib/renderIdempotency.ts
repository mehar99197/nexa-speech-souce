/**
 * Deterministic render idempotency keys.
 *
 * The key is derived from the project id + a content hash of the draft, so a
 * double-click (or a retry of the same unchanged draft) reuses one key and
 * the server returns the original job instead of charging twice. It must
 * never embed `Date.now()` or any other wall-clock value — a new key per
 * click defeats idempotency. Editing the draft changes the hash, so a
 * genuinely new render correctly gets a new key.
 */

/** FNV-1a 32-bit hash, rendered as 8 hex chars. Deterministic, no I/O. */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Canonical JSON: sorted keys, so key order can never change the hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

export function buildRenderIdempotencyKey(projectId: string, draft: unknown): string {
  return `studio_${projectId}_${fnv1aHex(canonicalJson(draft))}`;
}
