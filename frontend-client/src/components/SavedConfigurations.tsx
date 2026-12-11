import { useState } from 'react';
import { t } from '../i18n';
import type { Customization } from '../types';
import { isProductDraft, restoreCustomization, saveCustomization, type ProductDraft } from '../store/useProductDraft';
import { usePersistentState } from '../store/usePersistentState';
import { createId } from '../utils/ids';

interface SavedConfiguration {
  id: string;
  name: string;
  draft: ProductDraft;
}

function isSavedConfigurations(value: unknown): value is SavedConfiguration[] {
  if (!Array.isArray(value) || value.length > 20) return false;
  const ids = new Set<string>();
  return value.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
    const item = Object.fromEntries(Object.entries(entry));
    if (typeof item.id !== 'string' || item.id.length === 0 || ids.has(item.id)
      || typeof item.name !== 'string' || item.name.trim().length === 0 || item.name.length > 80
      || !isProductDraft(item.draft)) return false;
    ids.add(item.id);
    return true;
  });
}

interface Props {
  productId: string;
  customization: Customization;
  quantity: number;
  onRestore: (customization: Customization, quantity: number) => void;
}

export function SavedConfigurations({ productId, customization, quantity, onRestore }: Props) {
  const [name, setName] = useState('');
  const [saved, setSaved, persistenceError] = usePersistentState<SavedConfiguration[]>(
    `printforge.savedConfigurations:${productId}`, () => [], isSavedConfigurations,
  );
  const save = () => {
    if (!name.trim() || saved.length >= 20) return;
    const id = createId();
    setSaved((previous) => [...previous, {
      id, name: name.trim(),
      draft: { version: 1, customization: saveCustomization(customization), quantity },
    }]);
    setName('');
  };
  return (
    <section className="card">
      <h2>{t('Saved configurations')}</h2>
      <p className="muted">{t('Saved only in this browser, including uploaded textures.')}</p>
      {persistenceError && <p className="banner banner--warning" role="alert">{persistenceError}</p>}
      <label className="field">
        <span>{t('Configuration name')}</span>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
      </label>
      <button type="button" className="btn btn--ghost" disabled={!name.trim() || saved.length >= 20} onClick={save}>
        {t('Save configuration')}
      </button>
      {saved.length >= 20 && <p>{t('You can save up to 20 configurations per product.')}</p>}
      {saved.length > 0 && (
        <ul>
          {saved.map((item) => (
            <li key={item.id}>
              {item.name}{' '}
              <button type="button" className="btn btn--ghost"
                aria-label={t('Restore {value0}', { value0: item.name })}
                onClick={() => onRestore(restoreCustomization(item.draft.customization), item.draft.quantity)}>
                {t('Restore')}
              </button>
              <button type="button" className="btn btn--ghost" disabled={saved.length >= 20}
                aria-label={t('Duplicate {value0}', { value0: item.name })}
                onClick={() => {
                  const id = createId();
                  setSaved((previous) => previous.length >= 20 ? previous : [...previous, {
                    ...item, id, name: t('Copy of {value0}', { value0: item.name }).slice(0, 80),
                  }]);
                }}>
                {t('Duplicate')}
              </button>
              <button type="button" className="btn btn--ghost"
                aria-label={t('Delete saved configuration {value0}', { value0: item.name })}
                onClick={() => setSaved((previous) => previous.filter((entry) => entry.id !== item.id))}>
                {t('Remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
