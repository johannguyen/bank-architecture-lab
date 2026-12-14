import {api} from '../api';

export type Profile = { developer: boolean; operator: boolean; username: string };
export type Application = {
  id: string; name: string; clientId: string; returnUrl: string; receivingAccount: string | number;
  status: 'Pending' | 'Approved' | 'Rejected';
  credentialStatus: 'NotIssued' | 'Active' | 'Revoked' | 'RecoveryRequired';
  createdAt: string; reviewedAt?: string | null; issuedAt?: string | null;
  roles?: string[]; ownerUsername?: string | null; reason?: string | null;
};
export type Registration = { name: string; clientId: string; returnUrl: string; receivingAccount: string };
export type Credentials = { clientId: string; clientSecret: string; apiUrl: string; tokenEndpoint: string; returnUrl: string; roles: string[] };
export type CredentialAction = 'issue' | 'rotate' | 'revoke';
type Review = 'approve' | 'reject';

const base = '/api/developer';
const appUrl = (id: string) => base + '/apps/' + encodeURIComponent(id);
const post = (body: object): RequestInit => ({
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), redirect: 'error',
});
export const getProfile = (signal: AbortSignal): Promise<Profile> => api(base + '/me', {signal, redirect:'error'});
export const getApplications = (signal: AbortSignal): Promise<{ apps: Application[] }> => api(base + '/apps', {signal, redirect:'error'});
export const register = (form: Registration): Promise<unknown> => api(base + '/apps', post(form));
export const review = (id: string, action: Review, reason?: string): Promise<unknown> => api(appUrl(id) + '/' + action, post(reason ? {reason} : {}));
export async function credentialAction(id: string, action: CredentialAction): Promise<Credentials | null> {
  const data = await api(appUrl(id) + '/credentials', post({action}));
  if (action === 'revoke') return null;
  if (!data || typeof data.clientId !== 'string' || typeof data.clientSecret !== 'string' || !data.clientSecret ||
    typeof data.apiUrl !== 'string' || typeof data.tokenEndpoint !== 'string' || typeof data.returnUrl !== 'string' ||
    !Array.isArray(data.roles) || data.roles.some((role: unknown) => typeof role !== 'string')) {
    throw new Error('The credential response was incomplete. Refresh status before retrying.');
  }
  return data as Credentials;
}
