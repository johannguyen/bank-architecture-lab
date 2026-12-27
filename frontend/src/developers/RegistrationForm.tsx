import type {PortalModel} from './portal-controller';

type Props=Pick<PortalModel,'form'|'edit'|'pending'|'save'>;

export function RegistrationForm({form,edit,pending,save}:Props){
  return <section className="bank-surface portal-panel" aria-labelledby="registration-title">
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
        </form></section>;
}
