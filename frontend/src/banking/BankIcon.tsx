import type {ReactNode} from 'react';

export type IconName='bank'|'home'|'wallet'|'activity'|'sliders'|'code'|'logout'|'send'|'next'|'incoming'|'outgoing'|'close'|'search';
const icons:Record<IconName,ReactNode>={
  bank:<><path d="M3 9h18L12 3 3 9Zm0 12h18M6 17v-5m6 5v-5m6 5v-5"/></>,
  home:<><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  wallet:<><path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V7"/><path d="M21 13h-4a2 2 0 0 0 0 4h4"/></>,
  activity:<><path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 3v6m8 0v6m-7 0v6"/></>,
  sliders:<><path d="M5 4v7m0 4v5m7-16v11m0 4v1m7-16v3m0 4v9"/><circle cx="5" cy="13" r="2"/><circle cx="12" cy="17" r="2"/><circle cx="19" cy="9" r="2"/></>,
  code:<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/>,
  logout:<path d="M11 5H5v14h6m3-12 5 5-5 5m5-5H9"/>,
  send:<path d="m3 11 18-8-7 18-3-8-8-2Zm8 2 10-10"/>,
  next:<path d="M4 12h15m-6-6 6 6-6 6"/>,
  incoming:<path d="M18 6 6 18m0-8v8h8"/>,
  outgoing:<path d="M6 18 18 6m-8 0h8v8"/>,
  close:<path d="M6 6l12 12M6 18 18 6"/>,
  search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
};

export function BankIcon({name}:{name:IconName}){
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

