import { t } from '@app/i18n';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { TEXTURE_ACCEPTED_TYPES, TEXTURE_MAX_DIMENSION } from '@app/config';
import type { TextureConfig } from '@app/types';
import { fileToResizedDataUrl, ImageUploadError } from '@app/utils/image';
import { formatPrice } from '@app/utils/pricing';
import { DEFAULT_TEXTURE_ADJUSTMENTS, prepareTexture, type TextureAdjustments } from '../../utils/texturePreparation';

interface Props {
  config: TextureConfig;
  value: string | null;
  onChange: (dataUrl: string | null) => void;
  priceScope?: string;
}

export function TextureUpload({ config, value, onChange, priceScope }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const requestId = useRef(0);
  const preparationId = useRef(0);
  const [source, setSource] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<string | null>(null);
  const [settings, setSettings] = useState<TextureAdjustments>({ ...DEFAULT_TEXTURE_ADJUSTMENTS });

  useEffect(() => () => { requestId.current += 1; preparationId.current += 1; }, []);
  useEffect(() => {
    const id = ++preparationId.current;
    if (!source) return;
    setBusy(true);
    setPrepared(null);
    setError(null);
    void prepareTexture(source, settings).then((result) => {
      if (id === preparationId.current) setPrepared(result);
    }).catch((err: unknown) => {
      if (id === preparationId.current) setError(err instanceof Error ? err.message : t("Could not prepare texture."));
    }).finally(() => { if (id === preparationId.current) setBusy(false); });
    return () => { preparationId.current++; };
  }, [source, settings]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const currentRequest = ++requestId.current;
    preparationId.current++;
    setSource(null);
    setPrepared(null);
    setError(null);
    setBusy(true);
    try {
      const dataUrl = await fileToResizedDataUrl(file, TEXTURE_MAX_DIMENSION);
      if (requestId.current === currentRequest) {
        setSettings({ ...DEFAULT_TEXTURE_ADJUSTMENTS });
        setSource(dataUrl);
      }
    } catch (err) {
      if (requestId.current !== currentRequest) return;
      if (!(err instanceof ImageUploadError)) console.warn('Could not process texture image', err);
      setError(err instanceof ImageUploadError ? err.message : t("Something went wrong while processing the image."));
    } finally {
      if (requestId.current === currentRequest) {
        setBusy(false);
        if (inputRef.current) inputRef.current.value = '';
      }
    }
  }

  function removeTexture() {
    cancelPreparation();
    onChange(null);
  }

  function cancelPreparation() {
    requestId.current += 1;
    preparationId.current += 1;
    setSource(null);
    setPrepared(null);
    setBusy(false);
    setError(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void handleFile(e.dataTransfer.files[0]);
  }

  return (
    <fieldset className="option-group">
      <legend>
        {t("Picture texture")} <span className="option-group__price">+{formatPrice(config.price)} {priceScope}</span>
      </legend>
      <p className="option-group__desc">
        {t("Upload a photo or pattern — it is embossed into the surface as a relief in your chosen color.")}
      </p>
      {value ? (
        <div className="texture-current">
          <img src={value} alt={t("Your uploaded texture")} />
          <div className="texture-current__actions">
            <button type="button" className="btn btn--ghost" onClick={() => inputRef.current?.click()}>
              {t("Replace")}
            </button>
            <button type="button" className="btn btn--ghost btn--danger" onClick={removeTexture}>
              {t("Remove")}
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`dropzone ${dragging ? 'is-dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
        >
          {busy ? t("Processing…") : <>{t("Drop an image here or")} <u>{t("browse")}</u><small>{t("PNG, JPEG or WebP")}</small></>}
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={TEXTURE_ACCEPTED_TYPES.join(',')}
        hidden
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      {(source || busy) && <section role="dialog" aria-modal="false" aria-label={t("Prepare picture texture")}>
        <h3>{t("Prepare picture texture")}</h3>
        {prepared && <img src={prepared} alt={t("Prepared relief preview")} style={{ maxWidth: '100%', maxHeight: 240 }} />}
        {source && <>
          {(['cropX', 'cropY', 'cropWidth', 'cropHeight', 'brightness', 'contrast'] as const).map((field) => <label key={field}>
            {t(field)} <input type="number" aria-label={t(field)} value={Number.isFinite(settings[field]) ? settings[field] : ''}
              min={field === 'brightness' || field === 'contrast' ? -100 : field.includes('Width') || field.includes('Height') ? 1 : 0} max={100}
              onChange={(event) => { setPrepared(null); setSettings((previous) => ({ ...previous, [field]: event.target.valueAsNumber })); }} />
          </label>)}
          <button type="button" className="btn btn--ghost" onClick={() => {
            setPrepared(null); setSettings((previous) => ({ ...previous, quarterTurns: (previous.quarterTurns + 1) % 4 }));
          }}>{t("Rotate 90°")}</button>
          <label><input type="checkbox" checked={settings.invert} onChange={(event) => {
            setPrepared(null); setSettings((previous) => ({ ...previous, invert: event.target.checked }));
          }} /> {t("Invert grayscale")}</label>
          <button type="button" className="btn btn--ghost" onClick={() => { setPrepared(null); setSettings({ ...DEFAULT_TEXTURE_ADJUSTMENTS }); }}>{t("Reset preparation")}</button>
          <button type="button" className="btn btn--primary" disabled={busy || !prepared || !!error} onClick={() => {
            if (prepared) { onChange(prepared); cancelPreparation(); }
          }}>{t("Apply prepared texture")}</button>
        </>}
        <button type="button" className="btn btn--ghost" onClick={cancelPreparation}>{t("Cancel preparation")}</button>
      </section>}
      {error && <p className="field__help is-error">{error}</p>}
    </fieldset>
  );
}
