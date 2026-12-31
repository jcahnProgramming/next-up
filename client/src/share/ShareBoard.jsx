import { useEffect, useId, useRef, useState } from 'react';
import { shareLink } from '../boards/codes.js';
import { copyText } from '../chrome/copyText.js';
import { CopyIcon, ShareIcon } from '../chrome/icons.jsx';
import { Overlay } from '../chrome/Overlay.jsx';
import { useTopbar } from '../chrome/topbar.jsx';
import { useAskName } from '../prefs/NamePrompt.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { createShare, loadShare, whyNot } from './api.js';
import './share.css';

/**
 * The top bar's Share, mounted by one press of it. If the board has a link, it's copied and that's all. If not, this
 * says what viewers can see first; confirming makes the link (logged, so it asks the display name) and copies it.
 * A browser that won't let the page copy gets the link in a box to copy by hand.
 */
export function ShareBoard({ code, hasPassword, onClose, onLocked, onGone }) {
  const { toast } = useTopbar();
  const askName = useAskName();
  const [stage, setStage] = useState({ kind: 'checking' }); // checking | explain | byHand { link }
  const latest = useRef({});
  latest.current = { toast, onClose, onLocked, onGone };

  const copy = async (token) => {
    const link = shareLink(token);
    if (!(await copyText(link))) return setStage({ kind: 'byHand', link });
    latest.current.toast('View-only link copied');
    return latest.current.onClose();
  };
  // The board moved on (locked, purged): its page takes over. True when it did.
  const lost = (r) => {
    if (r.kind !== 'locked' && r.kind !== 'free') return false;
    latest.current.onClose();
    if (r.kind === 'locked') latest.current.onLocked(r.changed);
    else latest.current.onGone();
    return true;
  };

  useEffect(() => {
    let live = true;
    loadShare(code).then((r) => {
      if (!live || lost(r)) return undefined;
      if (r.kind === 'ok' && r.deleting) {
        latest.current.toast('This board is being deleted, so it can’t be shared unless it’s restored.', 'error');
        return latest.current.onClose();
      }
      if (r.kind === 'ok') return r.share.on ? copy(r.share.token) : setStage({ kind: 'explain' });
      latest.current.toast(r.kind === 'error' && r.offline ? 'You’re offline, so the link couldn’t be copied.' : 'Couldn’t get the link. Try again.', 'error');
      return latest.current.onClose();
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const create = async () => {
    if (!(await askName(`share ${code}`))) return null;
    const r = await createShare(code);
    if (lost(r)) return null;
    if (r.kind !== 'ok') return whyNot(r);
    await copy(r.share.token);
    return null;
  };

  if (stage.kind === 'checking') return null;
  if (stage.kind === 'byHand') return <CopyByHand link={stage.link} onClose={onClose} />;
  return (
    <ConfirmDialog
      icon={<ShareIcon size={22} />}
      tone="ic-accent"
      title="Share a view-only link?"
      action="Create and copy link"
      busyLabel="Creating…"
      onConfirm={create}
      onClose={onClose}
    >
      <WhatViewersSee hasPassword={hasPassword} />
      <p className="modal-note">You can replace the link or turn it off in Settings.</p>
    </ConfirmDialog>
  );
}

/** What a share link shows and what it doesn't. Settings' Create link says the same. */
export function WhatViewersSee({ hasPassword }) {
  return (
    <div className="modal-text">
      <p>
        <b>Anyone with the link can see</b> the three lanes and, for each game, its name, art, go-live date and how many
        people signed up. It updates live.
      </p>
      <p>
        <b>They can’t see</b> the board’s code, server info, who signed up or the history, and they can’t change
        anything.{hasPassword ? ' They won’t need the board’s password.' : ''}
      </p>
    </div>
  );
}

export function CopyByHand({ link, onClose }) {
  const titleId = useId();
  const { toast } = useTopbar();
  const input = useRef(null);
  const copy = async () => {
    if (await copyText(link)) {
      toast('View-only link copied');
      return onClose();
    }
    input.current?.focus();
    return input.current?.select();
  };
  return (
    <Overlay kind="modal" labelledBy={titleId} onClose={onClose}>
      <div className="modal-body">
        <h2 id={titleId} className="display modal-title">
          Copy the link
        </h2>
        <p className="modal-text">This browser didn’t let Next Up copy it for you. Copy it from here.</p>
        <input ref={input} className="field-input field-mono" value={link} readOnly aria-labelledby={titleId} onFocus={(e) => e.target.select()} data-autofocus />
        <div className="modal-actions">
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Done
          </button>
          <button type="button" className="btn btn-primary" onClick={copy}>
            <CopyIcon />
            Copy link
          </button>
        </div>
      </div>
    </Overlay>
  );
}
