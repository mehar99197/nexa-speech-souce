/**
 * Priority 3 — Client `IndexedDB` Privacy Vault & Pure-TS Bulk ZIP Bundler.
 * Stores synthesized clips, partial-job recovery tokens, and project snapshots locally.
 */

export interface VaultClipItem {
  id: string;
  title: string;
  voiceId: string;
  modelId: string;
  audioBase64: string;
  mimeType: string;
  createdAt: string;
  jobId?: string;
}

const DB_NAME = 'nexaspeech_privacy_vault_v1';
const STORE_NAME = 'clips';
const fallbackClips = new Map<string, VaultClipItem>();

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveClipToVault(item: VaultClipItem): Promise<void> {
  // Opt-out gate: when the user turns Vault saving off in the Device AI &
  // Privacy Vault panel, syntheses are no longer accumulated silently.
  if (!isVaultSavingEnabled()) return;
  fallbackClips.set(item.id, item);
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function listVaultClips(): Promise<VaultClipItem[]> {
  const db = await openVaultDb();
  if (!db) {
    return Array.from(fallbackClips.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const items = (req.result as VaultClipItem[]) || [];
      resolve(items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    };
    req.onerror = () => resolve(Array.from(fallbackClips.values()));
  });
}

const VAULT_SAVE_KEY = 'nexaspeech_vault_save_enabled';

/** Clips are saved by default; the user can opt out in the Vault panel. */
export function isVaultSavingEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    return localStorage.getItem(VAULT_SAVE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setVaultSavingEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(VAULT_SAVE_KEY, enabled ? 'true' : 'false');
  } catch {
    /* storage unavailable — saving stays enabled */
  }
}

export async function deleteVaultClip(id: string): Promise<void> {
  fallbackClips.delete(id);
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function clearVaultClips(): Promise<void> {
  fallbackClips.clear();
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Bundles multiple vault audio clips into a valid standard `.zip` archive in-browser
 * without external binary bloat.
 */
export function buildBulkZipArchive(files: Array<{ filename: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.filename);
    const crc = crc32(file.data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, file.data.length, true);
    lv.setUint32(22, file.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, file.data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, file.data.length, true);
    cv.setUint32(24, file.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + file.data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
