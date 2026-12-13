import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/errors';
import { dismissUndo, UNDO_TIMEOUT_MS, type UndoOffer, useUndoOffer } from '@/lib/undo';

const EDITABLE = 'input, textarea, select, [contenteditable="true"], [role="dialog"]';

/**
 * “Moved to the trash · Undo” after a deletion. It disappears after a few seconds
 * (not while the pointer or focus is on it); ⌘Z / Ctrl+Z undoes outside of fields.
 */
export function UndoNotice() {
  const offer = useUndoOffer();
  return (
    // The live region stays in the page so screen readers announce new notices.
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom)+0.75rem)] z-40 flex justify-center px-4 md:bottom-6"
    >
      {/* Keyed: a new deletion starts with a fresh timer and state. */}
      {offer && <Notice key={offer.id} offer={offer} />}
    </div>
  );
}

function Notice({ offer }: { offer: UndoOffer }) {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (paused || busy || error) return;
    const timer = window.setTimeout(() => dismissUndo(offer.id), UNDO_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [offer.id, paused, busy, error]);

  const undo = useCallback(() => {
    if (busy) return;
    setBusy(true);
    offer.undo().then(
      () => dismissUndo(offer.id),
      (e: unknown) => {
        setBusy(false);
        setError(e);
      },
    );
  }, [offer, busy]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'z') return;
      if ((event.target as HTMLElement | null)?.closest(EDITABLE)) return;
      event.preventDefault();
      undo();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo]);

  return (
    <div
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto flex max-w-full items-center gap-3 rounded-md border border-border-strong bg-background py-1.5 pr-1.5 pl-3.5 text-sm shadow-overlay"
    >
      <span className="line-clamp-2 min-w-0">
        {error
          ? errorMessage(t, error)
          : offer.name
            ? t('undo.movedNamed', { name: offer.name })
            : t('undo.moved')}
      </span>
      {!error && (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={undo}
          aria-keyshortcuts="Control+Z Meta+Z"
        >
          {t('undo.undo')}
        </Button>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('common.close')}
        onClick={() => dismissUndo(offer.id)}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
