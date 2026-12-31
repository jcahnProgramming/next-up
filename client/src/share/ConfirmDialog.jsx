import { useId, useState } from 'react';
import { Overlay } from '../chrome/Overlay.jsx';
import { WarningIcon } from '../chrome/icons.jsx';

/**
 * A confirmation (design/v1 .modal): an icon, a question, what happens, Cancel and the action. onConfirm() does it and
 * resolves to null when that's that (the caller closes it), or to what went wrong, which is said here.
 */
export function ConfirmDialog({ icon, tone = 'ic-warn', title, children, action, busyLabel, danger = false, onConfirm, onClose }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const confirm = async () => {
    if (busy) return;
    setFailed(null);
    setBusy(true);
    const error = await onConfirm();
    setBusy(false);
    setFailed(error);
  };
  return (
    <Overlay kind="modal" labelledBy={titleId} onClose={busy ? undefined : onClose}>
      <div className="modal-body">
        <span className={`icon-circle icon-circle-sm ${tone}`}>{icon}</span>
        <h2 id={titleId} className="display modal-title">
          {title}
        </h2>
        {children}
        {failed && (
          <p className="banner banner-err" role="alert">
            <WarningIcon />
            <span className="banner-text">{failed}</span>
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-quiet" onClick={onClose} disabled={busy} data-autofocus>
            Cancel
          </button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={confirm} aria-disabled={busy || undefined}>
            {busy ? (
              <>
                <span className="spin" aria-hidden="true" />
                {busyLabel}
              </>
            ) : (
              action
            )}
          </button>
        </div>
      </div>
    </Overlay>
  );
}
