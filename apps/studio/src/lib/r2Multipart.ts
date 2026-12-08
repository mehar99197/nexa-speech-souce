import { studioApi } from './api';

/**
 * Direct-to-R2/S3 multipart upload (up to 5 GiB, 16 MiB parts) — the browser
 * PUTs each part straight to the presigned URL, so multi-GB media never
 * buffers through the Hostinger control API.
 *
 * Flow: POST /api/v1/media/presign-multipart -> PUT part URLs in order ->
 * POST /api/v1/video_translate/create (or any consumer) with the returned
 * `r2_key`. NOTE: the control-api currently has no
 * POST /api/v1/media/complete-multipart endpoint (see
 * NOTES-FOR-OTHER-OWNERS.md); the R2 key is treated as staged once all part
 * PUTs return 2xx, which matches how the backend's presign response is
 * consumed today.
 */

export const MULTIPART_PART_SIZE = 16 * 1024 * 1024; // 16 MiB, matches control-api
export const MULTIPART_MAX_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB

export function computePartPlan(sizeBytes: number, partSize = MULTIPART_PART_SIZE): Array<{ partNumber: number; start: number; end: number }> {
  if (sizeBytes < 0 || sizeBytes > MULTIPART_MAX_BYTES) {
    throw new Error('Direct multipart uploads support up to 5 GiB per asset');
  }
  const partCount = Math.max(1, Math.ceil(sizeBytes / partSize));
  return Array.from({ length: partCount }, (_, idx) => ({
    partNumber: idx + 1,
    start: idx * partSize,
    end: Math.min(sizeBytes, (idx + 1) * partSize),
  }));
}

export interface PresignedPart {
  partNumber: number;
  putUrl: string;
}

export async function uploadFileMultipart(
  file: File,
  onProgress?: (uploadedBytes: number, totalBytes: number, partNumber: number, partCount: number) => void
): Promise<{ asset_id: string; r2_key: string; partsUploaded: number }> {
  const plan = computePartPlan(file.size);
  const presign = await studioApi<{
    asset_id: string;
    r2_key: string;
    bucket: string;
    parts: PresignedPart[];
  }>('/api/v1/media/presign-multipart', {
    method: 'POST',
    body: { filename: file.name, size_bytes: file.size },
  });
  if (!presign.ok || !presign.data) {
    throw new Error(presign.error?.message || 'Failed to presign multipart upload');
  }
  const { asset_id, r2_key, parts } = presign.data;
  if (parts.length < plan.length) {
    throw new Error(`Presign returned ${parts.length} part URLs for ${plan.length} planned parts`);
  }

  let uploaded = 0;
  for (const part of plan) {
    const url = parts[part.partNumber - 1]?.putUrl;
    if (!url) throw new Error(`Missing presigned URL for part ${part.partNumber}`);
    const chunk = file.slice(part.start, part.end);
    const resp = await fetch(url, { method: 'PUT', body: chunk });
    if (!resp.ok) {
      throw new Error(`Part ${part.partNumber} upload failed (HTTP ${resp.status})`);
    }
    uploaded += part.end - part.start;
    onProgress?.(uploaded, file.size, part.partNumber, plan.length);
  }
  return { asset_id, r2_key, partsUploaded: plan.length };
}
