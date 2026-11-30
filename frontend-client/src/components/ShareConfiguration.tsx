import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError } from '../api/client';
import { t } from '../i18n';
import type { Customization } from '../types';

interface Props {
  productId: string;
  customization: Customization;
  quantity: number;
  canShare: boolean;
  onRestore: (customization: Customization, quantity: number) => void;
}

export function ShareConfiguration({ productId, customization, quantity, canShare, onRestore }: Props) {
  const [params, setParams] = useSearchParams();
  const token = params.get('configuration');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [restored, setRestored] = useState(false);
  const requestVersion = useRef(0);
  useEffect(() => {
    setBusy(false);
    return () => { requestVersion.current++; };
  }, [productId, token]);

  async function share() {
    const version = requestVersion.current;
    const url = new URL(window.location.href);
    setBusy(true);
    setError('');
    setLink('');
    try {
      const { id } = await api.createSharedConfiguration({ productId, customization, quantity });
      if (version !== requestVersion.current) return;
      url.search = '';
      url.hash = '';
      url.searchParams.set('configuration', id);
      setLink(url.toString());
    } catch (err) {
      if (version !== requestVersion.current) return;
      setError(err instanceof ApiError ? err.message : t('Could not create the share link.'));
    } finally {
      if (version === requestVersion.current) setBusy(false);
    }
  }

  async function restore() {
    if (!token) return;
    const version = requestVersion.current;
    setBusy(true);
    setError('');
    try {
      const saved = await api.getSharedConfiguration(token);
      if (version !== requestVersion.current) return;
      if (saved.productId !== productId) {
        setError(t('This link is for a different product.'));
        return;
      }
      onRestore(saved.customization, saved.quantity);
      setRestored(true);
      const next = new URLSearchParams(params);
      next.delete('configuration');
      setParams(next, { replace: true });
    } catch (err) {
      if (version !== requestVersion.current) return;
      setError(err instanceof ApiError ? err.message : t('Could not restore the shared configuration.'));
    } finally {
      if (version === requestVersion.current) setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>{t('Share configuration')}</h2>
      <p className="muted">{t('Anyone with the link can see your choices, text and uploaded textures for seven days. Do not share sensitive information.')}</p>
      <button type="button" className="btn btn--ghost" disabled={busy || !canShare} onClick={() => void share()}>{t('Create share link')}</button>
      {!canShare && <p>{t('Fix configuration errors before sharing.')}</p>}
      {link && <label className="field"><span>{t('Share link')}</span><input readOnly value={link} onFocus={(event) => event.currentTarget.select()} /></label>}
      {token && <p><button type="button" className="btn btn--primary" disabled={busy} onClick={() => void restore()}>{t('Restore shared configuration')}</button></p>}
      {restored && <p role="status">{t('Shared configuration restored. Check options and current price before ordering.')}</p>}
      {error && <p className="banner banner--error" role="alert">{error}</p>}
    </section>
  );
}
