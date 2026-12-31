import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { shareLink } from '../boards/codes.js';
import { copyText } from '../chrome/copyText.js';
import { CopyIcon, ErrorIcon, RetryIcon, ShareIcon, WarningIcon } from '../chrome/icons.jsx';
import { useTopbar } from '../chrome/topbar.jsx';
import { useAskName } from '../prefs/NamePrompt.jsx';
import { DEFAULT_SHARE_TITLE, SHARE_TITLE_MAX, checkShareTitle } from '../../../server/core/shareRules.js';
import { createShare, loadShare, replaceShare, stopShare, titleShare, whyNot } from './api.js';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { CopyByHand, WhatViewersSee } from './ShareBoard.jsx';
import './share.css';

/** Loads something for a "This board" row: { kind: 'loading' | 'error' | 'ok', … }, set(result) and reload(). */
export function useBoardPart(load, code, onLost) {
  const [state, setState] = useState({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const lost = useRef(onLost);
  lost.current = onLost;
  useEffect(() => {
    let live = true;
    load(code).then((r) => {
      if (live && !lost.current(r)) setState(r.kind === 'ok' ? r : { kind: 'error', offline: r.offline });
    });
    return () => {
      live = false;
    };
  }, [load, code, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return [state, setState, reload];
}

/** The row's words while it's loading or couldn't be: never the same as "off" or "none". */
export function PartState({ state, what, onRetry }) {
  if (state.kind === 'loading') {
    return (
      <p className="board-settings-loading">
        <span className="spin" aria-hidden="true" />
        Checking the {what}…
      </p>
    );
  }
  return (
    <p className="banner banner-err" role="alert">
      <WarningIcon />
      <span className="banner-text">
        <b>Couldn’t load the {what}.</b> Nothing has changed.
      </span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
        <RetryIcon size={16} />
        Retry
      </button>
    </p>
  );
}

/**
 * After a dialog or form that took its own opener away: focus goes to `ref` rather than falling to the page or its
 * heading. Tried a few times, as the page may not have changed yet; never taken from anywhere else. Timers, not
 * animation frames: those pause in a hidden tab.
 */
let pending = [];
export function keepFocus(ref) {
  pending.forEach(clearTimeout); // only the latest change says where focus goes
  pending = [0, 60, 200].map((ms) =>
    setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at.matches('h1')) ref.current?.focus({ preventScroll: true });
    }, ms),
  );
}

/**
 * "This board"'s share link: create, copy, replace, turn off, and the shared page's title. `state` is the caller's
 * (BoardSettings.jsx): changing the password can replace the link too.
 */
export function ShareSettings({ code, hasPassword, state, setState, onRetry, onLost }) {
  const { toast } = useTopbar();
  const askName = useAskName();
  const [asking, setAsking] = useState(null); // null | 'create' | 'new' | 'off'
  const [byHand, setByHand] = useState(null);
  const heading = useRef(null);
  const share = state.share;

  const copy = async (token, done = 'View-only link copied') => {
    const link = shareLink(token);
    if (await copyText(link)) toast(done);
    else setByHand(link);
  };

  // Each confirmation: the display name, the change, then what came of it (null: done).
  const doing = (then, send, after) => async () => {
    if (!(await askName(then))) return null;
    const r = await send(code);
    if (onLost(r)) return null;
    if (r.kind !== 'ok') return whyNot(r);
    setAsking(null);
    setState(r);
    keepFocus(heading);
    await after(r.share);
    return null;
  };

  return (
    <div className="board-part">
      <div className="pw-state">
        <span className={`icon-circle icon-circle-row ${share?.on ? 'ic-accent' : 'ic-neutral'}`}>
          <ShareIcon size={18} />
        </span>
        <span className="pw-state-text">
          <span className="pw-state-title" ref={heading} tabIndex={-1}>
            {share ? (share.on ? 'Share link is on' : 'Share link is off') : 'Share link'}
          </span>
          <span className="pw-state-sub">
            {share?.on
              ? 'Anyone with the link can see the lanes and cards, but not server info, names or history. They can’t change anything.'
              : 'A view-only link: people can see the lanes and cards without the code, and can’t change anything.'}
          </span>
        </span>
        {share && !share.on && (
          <button type="button" className="btn btn-quiet" onClick={() => setAsking('create')}>
            Create link
          </button>
        )}
      </div>
      {!share && <PartState state={state} what="share link" onRetry={onRetry} />}
      {share?.on && (
        <>
          <div className="part-actions">
            <button type="button" className="btn btn-secondary" onClick={() => copy(share.token)}>
              <CopyIcon />
              Copy link
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setAsking('new')}>
              New link
            </button>
            <button type="button" className="btn btn-danger" onClick={() => setAsking('off')}>
              Turn off sharing
            </button>
          </div>
          <TitleForm code={code} title={share.title} onSaved={setState} onLost={onLost} />
        </>
      )}

      {asking === 'create' && (
        <ConfirmDialog
          icon={<ShareIcon size={22} />}
          tone="ic-accent"
          title="Share a view-only link?"
          action="Create and copy link"
          busyLabel="Creating…"
          onConfirm={doing(`share ${code}`, createShare, (s) => copy(s.token))}
          onClose={() => setAsking(null)}
        >
          <WhatViewersSee hasPassword={hasPassword} />
        </ConfirmDialog>
      )}
      {asking === 'new' && (
        <ConfirmDialog
          icon={<WarningIcon />}
          title="Make a new link?"
          action="Make a new link"
          busyLabel="Making it…"
          onConfirm={doing(`make a new share link for ${code}`, replaceShare, (s) => copy(s.token, 'New link copied. The old one has stopped working.'))}
          onClose={() => setAsking(null)}
        >
          <p className="modal-text">
            The old link stops working at once, for people viewing it right now too. Send the new one to anyone who should
            keep it.
          </p>
        </ConfirmDialog>
      )}
      {asking === 'off' && (
        <ConfirmDialog
          icon={<WarningIcon />}
          title="Turn off sharing?"
          action="Turn off sharing"
          busyLabel="Turning off…"
          danger
          onConfirm={doing(`turn off sharing for ${code}`, stopShare, () => toast('Sharing is off. The link has stopped working.'))}
          onClose={() => setAsking(null)}
        >
          <p className="modal-text">
            The link stops working at once, for people viewing it right now too. If you share the board again, it gets a
            new link.
          </p>
        </ConfirmDialog>
      )}
      {byHand && <CopyByHand link={byHand} onClose={() => setByHand(null)} />}
    </div>
  );
}

function TitleForm({ code, title, onSaved, onLost }) {
  const askName = useAskName();
  const { toast } = useTopbar();
  const id = useId();
  const [draft, setDraft] = useState(title ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDraft(title ?? '');
  }, [title]);
  const checked = checkShareTitle(draft, code);
  const dirty = !checked.ok || checked.title !== title;

  const submit = async (e) => {
    e.preventDefault();
    if (busy || !dirty) return;
    if (!checked.ok) return setError(checked.error);
    if (!(await askName(`title the shared page of ${code}`))) return undefined;
    setBusy(true);
    const r = await titleShare(code, checked.title);
    setBusy(false);
    if (onLost(r)) return undefined;
    if (r.kind !== 'ok') return setError(whyNot(r));
    toast(r.share.title ? 'Title saved' : `Title removed. The shared page says “${DEFAULT_SHARE_TITLE}”.`);
    return onSaved(r);
  };

  return (
    <form className="field" onSubmit={submit} noValidate>
      <label className="field-label" htmlFor={id}>
        Title on the shared page <span className="field-label-quiet">optional</span>
      </label>
      <div className="name-row">
        <input
          id={id}
          className="field-input"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          readOnly={busy}
          maxLength={SHARE_TITLE_MAX * 2}
          placeholder={DEFAULT_SHARE_TITLE}
          autoComplete="off"
          enterKeyHint="done"
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={`${id}-hint`}
        />
        <button type="submit" className="btn btn-secondary title-save" aria-disabled={busy || !dirty || undefined}>
          {busy ? 'Saving…' : !dirty && title ? 'Saved' : 'Save'}
        </button>
      </div>
      {error ? (
        <span id={`${id}-hint`} className="field-error" role="alert">
          <ErrorIcon />
          {error}
        </span>
      ) : (
        <span id={`${id}-hint`} className="field-hint">
          Up to {SHARE_TITLE_MAX} characters. Without one it says “{DEFAULT_SHARE_TITLE}”. It can’t have the board’s code in it.
        </span>
      )}
    </form>
  );
}
