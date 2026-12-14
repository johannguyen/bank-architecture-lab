import Keycloak from 'keycloak-js';

type PublicAuthConfig = {url: string; realm: string};
const defaultConfig: PublicAuthConfig = {url:'http://localhost:8191',realm:'banking-lab'};

const callback = () => {
  const path=window.location.pathname.replace(/\/$/,'');
  return window.location.origin+(path==='/approve-payment'||path==='/developers'||path==='/admin/simulation'?path:'/');
};
let provider: Keycloak | undefined;
let initialized: Promise<boolean> | undefined;
let refresh: Promise<boolean> | undefined;
let onExpired: (()=>void) | undefined;

async function configure(): Promise<Keycloak> {
  let config=defaultConfig;
  if (!import.meta.env.DEV) {
    const response=await fetch('/bank-auth-config.json',{cache:'no-store'});
    if (!response.ok) throw new Error('Public sign-in settings unavailable.');
    config=await response.json() as PublicAuthConfig;
    const url=new URL(config.url);
    const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((!loopback && url.protocol !== 'https:') || config.url !== url.origin || config.realm !== 'banking-lab') {
      throw new Error('Invalid Bank identity settings.');
    }
  }
  provider=new Keycloak({url:config.url,realm:config.realm,clientId:'bank-web'});
  provider.onAuthLogout=()=>onExpired?.();
  return provider;
}

export function initializeAuth() {
  initialized ??= configure().then(p=>p.init({pkceMethod:'S256',flow:'standard',checkLoginIframe:false}));
  return initialized;
}

export async function login() {
  if (!provider) {
    initialized=undefined;
    await initializeAuth();
  }
  if (!provider) throw new Error('Sign-in is unavailable.');
  await provider.login({redirectUri:callback()});
}
export async function logout() { await provider?.logout({redirectUri:callback()}); }
export const currentSubject = () => provider?.subject || '';

export async function bearer(): Promise<string> {
  const client=provider;
  if (!client?.authenticated) throw new Error('Sign in to continue.');
  // Keycloak-JS stores tokens in memory. Concurrent refreshes share one promise.
  refresh ??= client.updateToken(25).finally(()=>{ refresh=undefined; });
  try {
    await refresh;
  } catch {
    client.clearToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!client.token) throw new Error('Session expired. Sign in again.');
  return client.token;
}

export function onSessionExpired(callback:()=>void) {
  onExpired=callback;
}
