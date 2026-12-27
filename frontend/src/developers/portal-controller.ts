import { useEffect, useRef, useState, type FormEvent } from 'react';
import { type Application, type CredentialAction, type Credentials, type Profile, type Registration, credentialAction,
  getApplications, getProfile, register, review } from './api';

export type Confirmation = { application: Application; action: CredentialAction | 'approve' | 'reject' };
const emptyForm: Registration = { name: '', clientId: '', receivingAccount: '', returnUrl: '' };
const readable = (e: unknown) => e instanceof Error ? e.message : 'Request unavailable. Try again.';
export function usePortalController(signOut:()=>void) {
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
  const waiting = apps.filter(app=>app.status==='Pending').length;
  function switchView(next:'developer'|'operator'){
    setView(next);setSecret(undefined);closeConfirm();
  }
  function hideCredentials(){setSecret(undefined);setCopied('');}
  async function copyCredentials(){
    if(!secret)return;
    try { await navigator.clipboard.writeText(secret.clientSecret); setCopied('Secret copied.'); }
    catch { setCopied('Copy unavailable. Select and copy the secret manually.'); }
  }
  function exit(){setSecret(undefined);signOut();}
  return {
    profile,operatorView,visible,waiting,form,pending,loading,issue,notice,confirm,reason,secret,copied,
    confirmationRef,secretRef,setReason,refresh,edit,ask,closeConfirm,save,execute,switchView,hideCredentials,copyCredentials,exit,
  };
}

export type PortalModel=ReturnType<typeof usePortalController>;
