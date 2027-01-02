const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function user1Password(env) {
  const localBind = loopbackHosts.has(env.BANK_BIND_ADDRESS || '127.0.0.1');
  const publicOrigins = [env.BANK_PUBLIC_IDENTITY_URL, ...(env.BANK_WEB_ORIGINS ?? '').split(',')]
    .map(origin => origin?.trim()).filter(Boolean);
  const localOrigins = publicOrigins.every(origin => loopbackHosts.has(new URL(origin).hostname));
  const override = env.BANK_USER1_PASSWORD;
  if (override) {
    if (override.length < 20) throw new Error('BANK_USER1_PASSWORD override must be at least 20 characters.');
    return override;
  }
  return localBind && localOrigins ? 'user1' : env.LAB_DEMO_PASSWORD;
}
