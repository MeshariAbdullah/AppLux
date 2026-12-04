// =====================================================================
// 20260502132200 — the documents a party attaches to a request to update
// a dispute: storage bucket 'dispute-documents', object names
// "<rental>/<customer|merchant>/<file>". Dependency-free (unit-tested).
// =====================================================================

export const DISPUTE_DOCUMENTS_BUCKET = 'dispute-documents';
export const DISPUTE_DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export const DISPUTE_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const DISPUTE_DOCUMENTS_MAX = 10;
export const DISPUTE_TEXT_MIN = 10;
export const DISPUTE_TEXT_MAX = 4000;

export type DisputeDocumentRef = { path: string; name: string };

/** A storage object name the server accepts:
 *  "<rental>/<customer|merchant>/<file>", the file matching
 *  [A-Za-z0-9][A-Za-z0-9._-]{0,119}. The original name is kept for
 *  display only. */
export function disputeDocumentPath(contractId: string, party: 'customer' | 'merchant', file: { name: string; type?: string }, seed = Date.now()): string {
  const fromName = /\.([A-Za-z0-9]{1,8})$/.exec(file.name)?.[1]?.toLowerCase();
  const fromType: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const ext = fromName ?? (file.type ? fromType[file.type] : undefined) ?? 'bin';
  const rand = Math.random().toString(36).slice(2, 10) || 'x';
  return `${contractId}/${party}/${seed}-${rand}.${ext}`;
}

/** Whether a file can be attached (type and size); the server checks
 *  again (bucket limits, P0044). */
export function disputeDocumentProblem(file: { type: string; size: number }): 'type' | 'size' | null {
  if (!(DISPUTE_DOCUMENT_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size > DISPUTE_DOCUMENT_MAX_BYTES) return 'size';
  return null;
}

