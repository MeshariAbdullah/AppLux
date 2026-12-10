import { useT } from '@/lib/i18n';

/** Shown once a form restored a local draft (src/lib/useFormDraft.ts):
 *  what was typed is back; files are not kept on the device. */
export function DraftRestoredNote({
  withFiles = false,
  onDiscard,
  onDismiss,
}: {
  withFiles?: boolean;
  onDiscard?: () => void;
  onDismiss?: () => void;
}) {
  const t = useT();
  return (
    <div
      role="status"
      data-testid="draft-restored"
      className="rounded-xl2 bg-lavender-50 ring-1 ring-lavender-200 px-3.5 py-2.5 text-[12.5px] text-ink-700 leading-relaxed flex items-start justify-between gap-3"
    >
      <span>{t(withFiles ? 'formDraft.restoredFiles' : 'formDraft.restored')}</span>
      <span className="flex shrink-0 gap-3">
        {onDiscard && (
          <button type="button" data-testid="draft-discard" className="font-bold underline underline-offset-2" onClick={onDiscard}>
            {t('formDraft.discard')}
          </button>
        )}
        {onDismiss && (
          <button type="button" data-testid="draft-dismiss" className="font-bold underline underline-offset-2" onClick={onDismiss}>
            {t('formDraft.dismiss')}
          </button>
        )}
      </span>
    </div>
  );
}
