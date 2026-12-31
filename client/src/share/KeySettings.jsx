import { useEffect, useId, useRef, useState } from 'react';
import { PUBLIC_ORIGIN } from '../boards/codes.js';
import { copyText } from '../chrome/copyText.js';
import { Dropdown } from '../chrome/Dropdown.jsx';
import { CopyIcon, ErrorIcon, KeyIcon, WarningIcon } from '../chrome/icons.jsx';
import { useTopbar } from '../chrome/topbar.jsx';
import { useAskName } from '../prefs/NamePrompt.jsx';
import { KEY_NAME_MAX, KEY_PERMISSIONS, checkKeyName, permissionName } from '../../../server/core/shareRules.js';
import { createKey, loadKeys, removeKey, whyNot } from './api.js';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { PartState, keepFocus, useBoardPart } from './ShareSettings.jsx';
import './share.css';

/**
 * "This board"'s app keys: another app reads this one board, or moves its cards (server/keys/api.js). A new key is
 * shown here once, until Done; after that only its name, what it may do and when it was last used.
 */
export function KeySettings({ code, onLost }) {
  const { toast } = useTopbar();
  const askName = useAskName();
  const [state, setState, reload] = useBoardPart(loadKeys, code, onLost);
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState(null); // { key, secret }
  const [removing, setRemoving] = useState(null);
  const heading = useRef(null);
  const { keys, limit } = state;
  const full = Boolean(keys && keys.length >= limit);

  const remove = async () => {
    if (!(await askName(`remove the app key ${removing.name}`))) return null;
    const r = await removeKey(code, removing.id);
    if (onLost(r)) return null;
    if (r.kind !== 'ok') return whyNot(r);
    if (made?.key.id === removing.id) setMade(null);
    setRemoving(null);
    setState(r);
    keepFocus(heading);
    toast(`Removed ${removing.name}. It has stopped working.`);
    return null;
  };

  return (
    <div className="board-part">
      <div className="pw-state">
        <span className={`icon-circle icon-circle-row ${keys?.length ? 'ic-accent' : 'ic-neutral'}`}>
          <KeyIcon size={18} />
        </span>
        <span className="pw-state-text">
          <span className="pw-state-title" ref={heading} tabIndex={-1}>
            App keys{keys ? ` · ${keys.length} of ${limit}` : ''}
          </span>
          <span className="pw-state-sub">
            Let another app read this board, or move its cards. A key works on this board only, never sees server info,
            names or history{full ? '. Remove one to make another.' : ', and keeps working if the password changes.'}
          </span>
        </span>
        {keys && !making && !made && !full && (
          <button type="button" className="btn btn-quiet" onClick={() => setMaking(true)}>
            Create key
          </button>
        )}
      </div>
      {!keys && <PartState state={state} what="app keys" onRetry={reload} />}

      {making && (
        <KeyForm
          code={code}
          onLost={onLost}
          onCancel={() => {
            setMaking(false);
            keepFocus(heading);
          }}
          onMade={(r) => {
            setMaking(false);
            setMade(r);
            setState((s) => ({ ...s, keys: [...s.keys, r.key] }));
          }}
        />
      )}
      {made && (
        <NewKey
          made={made}
          onDone={() => {
            setMade(null);
            keepFocus(heading);
          }}
        />
      )}

      {keys?.length > 0 && (
        <ul className="key-list" aria-label="App keys">
          {keys.map((k) => (
            <li key={k.id} className="key-row">
              <span className="key-text">
                <span className="key-name">{k.name}</span>
                <span className="pw-state-sub">
                  {permissionName(k.permission)} · {k.lastUsedAt ? `last used ${when(k.lastUsedAt)}` : 'never used'}
                </span>
              </span>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => setRemoving(k)} aria-label={`Remove ${k.name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {removing && (
        <ConfirmDialog
          icon={<WarningIcon />}
          title={`Remove ${removing.name}?`}
          action="Remove key"
          busyLabel="Removing…"
          danger
          onConfirm={remove}
          onClose={() => setRemoving(null)}
        >
          <p className="modal-text">The app using it is cut off at once. This can’t be undone: to let it back in, make a new key.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

const PERMISSIONS = KEY_PERMISSIONS.map((p) => ({ value: p.id, label: p.name }));

function KeyForm({ code, onMade, onCancel, onLost }) {
  const askName = useAskName();
  const nameId = useId();
  const permissionId = useId();
  const input = useRef(null);
  const [name, setName] = useState('');
  const [permission, setPermission] = useState('read');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const checked = checkKeyName(name);
    if (!checked.ok) {
      setError(checked.error);
      input.current?.focus();
      return;
    }
    if (!(await askName(`create the app key ${checked.name}`))) return;
    setBusy(true);
    const r = await createKey(code, checked.name, permission);
    setBusy(false);
    if (onLost(r)) return;
    if (r.kind === 'ok') onMade(r);
    else setError(whyNot(r));
  };

  return (
    <form className="pw-form" onSubmit={submit} aria-label="Create an app key" noValidate>
      <div className="key-fields">
        <div className="field">
          <label className="field-label" htmlFor={nameId}>
            Name
          </label>
          <input
            ref={input}
            id={nameId}
            className="field-input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            readOnly={busy}
            maxLength={KEY_NAME_MAX * 2}
            placeholder="What will use it"
            autoComplete="off"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={`${nameId}-hint`}
          />
          {error ? (
            <span id={`${nameId}-hint`} className="field-error" role="alert">
              <ErrorIcon />
              {error}
            </span>
          ) : (
            <span id={`${nameId}-hint`} className="field-hint">
              Its moves show in History under this name.
            </span>
          )}
        </div>
        <div className="field">
          <span id={permissionId} className="field-label">
            It can
          </span>
          <Dropdown labelledBy={permissionId} value={permission} onChange={setPermission} options={PERMISSIONS} disabled={busy} />
        </div>
      </div>
      <div className="pw-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" aria-disabled={busy || undefined}>
          {busy ? (
            <>
              <span className="spin" aria-hidden="true" />
              Creating…
            </>
          ) : (
            'Create key'
          )}
        </button>
      </div>
    </form>
  );
}

// The one time the key is on screen. Focus lands on its heading, so a screen reader says what just happened.
function NewKey({ made, onDone }) {
  const { toast } = useTopbar();
  const titleId = useId();
  const title = useRef(null);
  const text = useRef(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const copy = async () => {
    if (await copyText(made.secret)) return toast('Key copied');
    window.getSelection()?.selectAllChildren(text.current);
    return toast('Couldn’t copy. The key is selected; copy it yourself.', 'error');
  };
  return (
    <section className="new-key" aria-labelledby={titleId}>
      <h3 id={titleId} ref={title} tabIndex={-1} className="pw-state-title">
        Copy {made.key.name}’s key now
      </h3>
      <span className="pw-state-sub">This is the only time it’s shown. If you lose it, remove it and make another.</span>
      <code ref={text} className="new-key-text">
        {made.secret}
      </code>
      <span className="pw-state-sub">
        The app sends it as a bearer token to <span className="code-text">{PUBLIC_ORIGIN}/api/app/board</span>.
      </span>
      <div className="pw-actions">
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          Done
        </button>
        <button type="button" className="btn btn-primary" onClick={copy}>
          <CopyIcon />
          Copy key
        </button>
      </div>
    </section>
  );
}

const when = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
