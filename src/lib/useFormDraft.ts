// =====================================================================
// useFormDraft — keeps a form's local draft (src/lib/formDraft.ts).
//
//   * RESTORE once per key, at mount: `onRestore(data)` receives what was
//     kept (already filtered by the form's allowlist).
//   * SAVE on every change — no debounce, so nothing typed waits on a
//     timer a frozen or discarded page would never run — and once more
//     when the page is hidden (`visibilitychange`), left (`pagehide`) or
//     frozen (`freeze`): a phone that switches app or locks the screen.
//   * `clear()` after a submit or a cancel: the draft is removed and no
//     longer written until the form changes again (a failed send, then
//     more typing, is kept again).
// =====================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildDraftData,
  parseDraft,
  serializeDraft,
  type DraftData,
  type FormDraftSpec,
} from '@/lib/formDraft';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readFormDraft(spec: FormDraftSpec, key: string | null): DraftData | null {
  const s = storage();
  if (!s || !key) return null;
  try {
    const raw = s.getItem(key);
    const data = parseDraft(spec, raw, Date.now());
    if (raw && !data) s.removeItem(key); // expired / malformed: forget it
    return data;
  } catch {
    return null;
  }
}

export function removeFormDraft(key: string | null): void {
  const s = storage();
  if (!s || !key) return;
  try {
    s.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

/** Write `data` (or remove the draft when null) right away. */
export function writeFormDraft(spec: FormDraftSpec, key: string | null, data: DraftData | null): void {
  const s = storage();
  if (!s || !key) return;
  try {
    if (data) s.setItem(key, serializeDraft(spec, data, Date.now()));
    else s.removeItem(key);
  } catch {
    /* storage full or unavailable — the form keeps working in memory */
  }
}

/** Calls `flush` whenever the page may be hidden, frozen or discarded. */
export function useFlushOnHide(flush: () => void): void {
  const ref = useRef(flush);
  ref.current = flush;
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') ref.current();
    };
    const onLeave = () => ref.current();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onLeave);
    document.addEventListener('freeze', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onLeave);
      document.removeEventListener('freeze', onLeave);
    };
  }, []);
}

type Options = {
  spec: FormDraftSpec;
  /** null while the form has no owner yet (e.g. the user is unknown). */
  key: string | null;
  /** The form's current values (the allowlist picks what is kept), or
   *  null when there is nothing to keep (empty form, or already sent). */
  values: Record<string, unknown> | null;
  /** The values of an untouched form: equal values do not count as typed. */
  pristine?: Record<string, unknown>;
  onRestore: (data: DraftData) => void;
};

export function useFormDraft({ spec, key, values, pristine, onRestore }: Options) {
  const [restored, setRestored] = useState(false);
  const restoredKeyRef = useRef<string | null>(null);
  const suppressedRef = useRef(false);
  /** The restore's values reach the form on the next render: the save
   *  in the same commit still sees the empty form and must not erase. */
  const skipNextSaveRef = useRef(false);
  const latestRef = useRef<DraftData | null>(null);
  const clearedSerializedRef = useRef<string>('');
  const serializedRef = useRef<string>('');
  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;

  // RESTORE — once per key.
  useEffect(() => {
    if (!key || restoredKeyRef.current === key) return;
    restoredKeyRef.current = key;
    suppressedRef.current = false;
    const data = readFormDraft(spec, key);
    if (data) {
      skipNextSaveRef.current = true;
      onRestoreRef.current(data);
      setRestored(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // SAVE — on every change, after the restore of this key.
  const data = values ? buildDraftData(spec, values, pristine) : null;
  const serialized = data ? JSON.stringify(data) : '';
  latestRef.current = data;
  serializedRef.current = serialized;
  useEffect(() => {
    if (!key || restoredKeyRef.current !== key) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    if (suppressedRef.current) {
      // Cleared (sent or cancelled): nothing is written until the person
      // changes the form again — a failed send keeps the typing going.
      if (serialized === clearedSerializedRef.current) return;
      suppressedRef.current = false;
    }
    writeFormDraft(spec, key, data);
    // `serialized` stands for `data`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, serialized]);

  useFlushOnHide(() => {
    if (!key || restoredKeyRef.current !== key || suppressedRef.current) return;
    writeFormDraft(spec, key, latestRef.current);
  });

  const clear = useCallback(() => {
    suppressedRef.current = true;
    clearedSerializedRef.current = serializedRef.current;
    removeFormDraft(key);
    setRestored(false);
  }, [key]);

  return { restored, clear, dismissRestored: () => setRestored(false) };
}
