import { useEffect, useRef, useState, type FormEvent } from 'react';
import { type Application, type CredentialAction, type Credentials, type Profile, type Registration, credentialAction,
  getApplications, getProfile, register, review } from './api';
import {BankIcon} from '../banking/BankIcon';
import {BankShell} from '../banking/BankShell';
import './portal.css';

type Confirmation = { application: Application; action: CredentialAction | 'approve' | 'reject' };
const emptyForm: Registration = { name: '', clientId: '', receivingAccount: '', returnUrl: '' };
const readable = (e: unknown) => e instanceof Error ? e.message : 'Request unavailable. Try again.';
const date = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(+d) ? '—' : new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'}).format(d);
};
const credentialLabel = (app: Application) => app.credentialStatus === 'NotIssued' ? 'Not issued' : app.credentialStatus === 'RecoveryRequired' ? 'Recovery required' : app.credentialStatus;

export function DeveloperPortal({ signOut }: { signOut: () => void }) {
  const [profile, setProfile] = useState<Profile>();
  const [apps, setApps] = useState<Application[]>([]);
  const [view, setView] = useState<'developer' | 'operator'>('developer');
  const [form, setForm] = useState(emptyForm);
  const [pending, setPending] = useState('');
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Confirmation>();
  const [reason, setReason] = useState('');
  const [secret, setSecret] = useState<Credentials>();
  const [copied, setCopied] = useState('');
  const [revision, setRevision] = useState(0);
  const mutation = useRef(false);
  const confirmationRef = useRef<HTMLElement>(null);
  const secretRef = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const identity = await getProfile(controller.signal);
        const data = identity.developer || identity.operator ? await getApplications(controller.signal) : {apps: []};
        if (!controller.signal.aborted) {
          setProfile(identity); setApps(data.apps); setIssue('');
          if (identity.operator && !identity.developer) setView('operator');
        }
      } catch (error) { if (!controller.signal.aborted) setIssue(readable(error)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void read();
    return () => controller.abort();
  }, [revision]);

  useEffect(() => { if (confirm) confirmationRef.current?.focus(); }, [confirm]);
  useEffect(() => { if (secret) secretRef.current?.focus(); }, [secret]);

  const refresh = () => { setLoading(true); setRevision(value => value + 1); };
  function edit(key: keyof Registration, value: string) { setForm(previous => ({...previous,[key]:value})); }
  function ask(item: Application, action: Confirmation['action'], initiator: HTMLElement) {
    returnFocus.current = initiator; setConfirm({application:item,action}); setReason(''); setIssue(''); setNotice('');
  }
  function closeConfirm() {
    setConfirm(undefined); setReason('');
    requestAnimationFrame(() => { if (returnFocus.current?.isConnected) returnFocus.current.focus(); });
  }
  async function act(key: string, operation: () => Promise<void>) {
    if (mutation.current) return;
    mutation.current=true; setPending(key); setIssue(''); setNotice('');
    try { await operation(); refresh(); }
    catch (error) { setIssue(readable(error)); }
    finally { mutation.current=false; setPending(''); }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act('register', async () => {
      await register({
        name:form.name.trim(), clientId:form.clientId.trim(), receivingAccount:form.receivingAccount.trim(),
        returnUrl:form.returnUrl.trim(),
      });
      setForm(emptyForm);
      setNotice('Application submitted for review.');
    });
  }
  function execute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirm) return;
    const {application,action}=confirm;
    void act(action, async () => {
      if (action === 'approve' || action === 'reject') {
        await review(application.id,action,reason.trim() || undefined);
        setNotice(action === 'approve' ? 'Application approved.' : 'Application rejected.');
      } else {
        setSecret(undefined); setCopied('');
        const value = await credentialAction(application.id,action);
        if (value) { setSecret(value); returnFocus.current=null; }
        else setNotice('Credential revoked.');
      }
      closeConfirm();
    });
  }

  const operatorView = !!profile?.operator && view === 'operator';
  const visible = operatorView ? [...apps].sort((a,b)=>Number(b.status==='Pending')-Number(a.status==='Pending'))
    : apps.filter(app => !profile?.operator || app.ownerUsername === profile.username);
  const canRotate = (app: Application) => app.credentialStatus==='Active'||app.credentialStatus==='RecoveryRequired';
  const waiting = apps.filter(app=>app.status==='Pending').length;
  return <BankShell navLabel="Developer navigation" portal contentClass="developer-portal"
    signOut={()=>{setSecret(undefined);signOut();}}
    navigation={<>
      {(!profile||profile.developer||!profile.operator)&&<button type="button" aria-current={!operatorView?'page':undefined}
        onClick={()=>{setView('developer');setSecret(undefined);closeConfirm();}}><BankIcon name="code"/>Applications</button>}
      {profile?.operator&&<button type="button" aria-current={operatorView?'page':undefined}
        onClick={()=>{setView('operator');setSecret(undefined);closeConfirm();}}><BankIcon name="activity"/>Review queue</button>}
    </>}>
    <header className="bank-page-header portal-heading"><h1>Developer portal</h1>
      <div className="portal-identity"><span className="portal-status">Sandbox</span>
        {profile&&<span className="portal-user">{profile.username}</span>}</div>
    </header>
    {issue && !confirm && <div role="alert" className="portal-error">{issue}</div>}
    {notice && <div role="status" className="portal-notice">{notice}</div>}
    {!profile ? <section className="bank-surface portal-panel">
      {loading ? <p role="status">Loading developer access…</p> : <button type="button" className="bank-secondary" onClick={refresh}>Retry</button>}
    </section> : !profile.developer && !profile.operator ? <section className="bank-surface portal-panel"><h2>Access required</h2><p>Your Bank identity does not have developer or operator access.</p></section> : <>
      {!operatorView && profile.developer && <section className="bank-surface portal-panel" aria-labelledby="registration-title">
        <h2 id="registration-title">Register application</h2>
        <form className="portal-form" onSubmit={save}>
          <label>Application name <input required maxLength={80} value={form.name} onChange={event=>edit('name',event.target.value)} /></label>
          <label>Client ID <input required minLength={10} maxLength={63} pattern={'[a-z][a-z0-9\\-]*-checkout'} aria-describedby="client-format"
            value={form.clientId} onChange={event=>edit('clientId',event.target.value)} autoCapitalize="none" spellCheck={false} />
            <small id="client-format">Starts with a lowercase letter; ends in -checkout.</small></label>
          <label>Receiving account number <input required inputMode="numeric" pattern="[0-9]{1,19}" maxLength={19}
            value={form.receivingAccount} onChange={event=>edit('receivingAccount',event.target.value)} /></label>
          <label>Exact return URL <input required type="url" maxLength={500} placeholder="https://app.example/payment-return"
            value={form.returnUrl} onChange={event=>edit('returnUrl',event.target.value)} spellCheck={false} /></label>
          <button type="submit" className="bank-primary" disabled={!!pending}>{pending === 'register' ? 'Submitting…' : 'Submit for review'}</button>
        </form>
      </section>}
      {confirm && <section className="bank-surface portal-panel portal-confirm" ref={confirmationRef} tabIndex={-1} aria-labelledby="confirm-title">
        <h2 id="confirm-title">{confirm.action[0].toUpperCase()+confirm.action.slice(1)} {confirm.action==='approve'||confirm.action==='reject' ? 'application' : 'credential'}</h2>
        {issue && <div className="portal-error" role="alert">{issue}</div>}
        <p>{confirm.application.name}{confirm.action==='rotate' ? ' · Replaces the current secret.' : confirm.action==='revoke' ? ' · Disables this credential.' : ''}</p>
        <form className="portal-form" onSubmit={execute}>
          {confirm.action==='reject' && <label>Reason (optional) <input maxLength={200} value={reason} onChange={event=>setReason(event.target.value)} /></label>}
          <div className="portal-actions">
            <button type="submit" className="bank-primary" disabled={!!pending}>{pending===confirm.action?'Working…':'Confirm'}</button>
            <button type="button" className="bank-secondary" onClick={closeConfirm} disabled={!!pending}>Back</button>
          </div>
        </form>
      </section>}
      {secret && !operatorView && <section className="bank-surface portal-panel portal-credentials" aria-labelledby="credentials-title" ref={secretRef} tabIndex={-1}>
        <div className="portal-section-head"><h2 id="credentials-title">Client credentials</h2>
          <button type="button" className="bank-secondary" onClick={()=>{setSecret(undefined);setCopied('');}}>Hide credentials</button></div>
        <p>Copy the secret now. It cannot be shown again. Keep it on your server.</p>
        <dl><dt>Client ID</dt><dd><code>{secret.clientId}</code></dd>
          <dt>Token endpoint</dt><dd><code>{secret.tokenEndpoint}</code></dd>
          <dt>API URL</dt><dd><code>{secret.apiUrl}</code></dd>
          <dt>Return URL</dt><dd><code>{secret.returnUrl}</code></dd>
          <dt>Roles</dt><dd>{secret.roles.join(', ')}</dd></dl>
        <label className="secret-field">Client secret <textarea rows={2} readOnly value={secret.clientSecret} autoComplete="off" spellCheck={false} /></label>
        <button type="button" className="bank-primary" onClick={async ()=>{
          try { await navigator.clipboard.writeText(secret.clientSecret); setCopied('Secret copied.'); }
          catch { setCopied('Copy unavailable. Select and copy the secret manually.'); }
        }}>Copy secret</button>
        {copied && <span className="copy-result" role="status">{copied}</span>}
      </section>}
      <section className="bank-surface portal-panel" aria-labelledby="applications-title">
        <div className="portal-section-head"><div><h2 id="applications-title">{operatorView?'Application review':'My applications'}</h2>
          {operatorView && <small>{waiting} pending</small>}</div>
          <button type="button" className="bank-secondary" disabled={loading || !!pending} onClick={refresh}>{loading?'Refreshing…':'Refresh'}</button></div>
        {!visible.length && <p className="portal-empty">{operatorView?'No applications to review.':'No applications yet.'}</p>}
        <ul className="portal-apps">{visible.map(app=><li key={app.id} className="portal-app">
          <div className="portal-section-head"><div><h3>{app.name}</h3><code>{app.clientId}</code></div>
            <span className={`portal-status status-${app.status.toLowerCase()}`}>{app.status}</span></div>
          <dl><dt>Receiving account</dt><dd>{app.receivingAccount}</dd><dt>Return URL</dt><dd><code>{app.returnUrl}</code></dd>
            {operatorView && app.ownerUsername && <><dt>Owner</dt><dd>{app.ownerUsername}</dd></>}
            <dt>Submitted</dt><dd>{date(app.createdAt)}</dd>
            {app.reviewedAt && <><dt>Reviewed</dt><dd>{date(app.reviewedAt)}</dd></>}
            {app.reason && <><dt>Review note</dt><dd>{app.reason}</dd></>}
            {app.status==='Approved' && <><dt>Credential</dt><dd>{credentialLabel(app)}{app.issuedAt ? ' · '+date(app.issuedAt) : ''}</dd></>}</dl>
          {operatorView && app.status==='Pending' && <div className="portal-actions">
            <button type="button" className="bank-primary" disabled={loading || !!pending} onClick={event=>ask(app,'approve',event.currentTarget)}>Approve</button>
            <button type="button" className="bank-secondary" disabled={loading || !!pending} onClick={event=>ask(app,'reject',event.currentTarget)}>Reject</button>
          </div>}
          {!operatorView && profile.developer && app.status==='Approved' && <div className="portal-actions">
            <button type="button" className="bank-primary" disabled={loading || !!pending} onClick={event=>ask(app,canRotate(app)?'rotate':'issue',event.currentTarget)}>
              {canRotate(app)?'Rotate credential':'Issue credential'}
            </button>
            {canRotate(app) && <button className="bank-secondary" type="button" disabled={loading || !!pending} onClick={event=>ask(app,'revoke',event.currentTarget)}>Revoke credential</button>}
          </div>}
        </li>)}</ul>
      </section>
    </>}
  </BankShell>;
}
