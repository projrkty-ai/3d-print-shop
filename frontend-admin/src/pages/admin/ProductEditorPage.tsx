import { formatNumber, t } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { LazyProductPreview as ProductPreview } from '../../components/LazyProductPreview';
import { ENGRAVING_FONTS, EXTRUDED_DEPTH_MM, EXTRUDED_LINE_SPACING, EXTRUDED_SIZE_MM, fontStack, MAX_ENGRAVING_LINES } from '../../config';
import { api, ApiError, toProductBody } from '../../api/client';
import { resolveAssetUrl } from '../../api/urls';
import { useProducts } from '../../store/ProductsContext';
import type { ColorOption, DecorationLayout, ExtrudedTextLayout, MeshFormat, ModelSpec, PlateSlicing, PreviewShape, Product, TextureConfig } from '../../types';
import { engravingLines } from '../../utils/engraving';
import { createId } from '../../utils/ids';
import { fileToResizedDataUrl, ImageUploadError } from '../../utils/image';
import { formatDimensions, maxUniformScale, minUniformScale } from '../../utils/sizing';
import type { MeshAnalysis } from '../../utils/mesh';
import { validateProduct } from '../../utils/validation';
import { LoadState } from '../../components/LoadState';
import { NotFoundPage } from '../NotFoundPage';
import { ModelFileCard } from './ModelFileCard';
import { includedProductPlates, plateParts } from '../../utils/meshPlates';
import { decorationLayoutFor, defaultExtrudedTextLayout } from '../../utils/decorationLayout';
import { DecorationLayoutEditor } from './DecorationLayoutEditor';
import { TextureLibraryEditor } from './TextureLibraryEditor';
import { useAdminData } from './useAdminData';
import { PrintVariantsEditor } from './PrintVariantsEditor';
import { defaultScaling, fitScaling, modelSizeValid, ScalingEditor } from './ScalingEditor';
import { Field, NumberInput } from './formFields';
import { LazyDescriptionEditor as DescriptionEditor } from '../../components/LazyDescriptionEditor';
import { ProductMetadataEditor } from './ProductMetadataEditor';
import { clearRecovery, makeRecovery, productDifferences, productRevision, readRecovery, writeRecovery, type ProductRecovery } from '../../utils/productRecovery';
import { useUnsavedProduct } from './useUnsavedProduct';
import { templateVolumeCm3 } from '../../../../shared/domain/utils/productFeatures';

const SAMPLE_TEXTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="white"/><path d="M0 0h128v128H0zM128 128h128v128H128z" fill="#555"/><circle cx="128" cy="128" r="70" fill="none" stroke="black" stroke-width="12"/></svg>')}`;

const SHAPE_LABELS: Record<PreviewShape, string> = {
  vase: t("Vase (lathe)"),
  cylinder: t("Cylinder"),
  box: t("Box / cube"),
  sphere: t("Sphere"),
};

function createEmptyProduct(): Product {
  const now = new Date().toISOString();
  return {
    id: '',
    name: '',
    description: '',
    category: '',
    material: 'PLA',
    model: { widthMm: 100, depthMm: 100, heightMm: 100, volumeCm3: 50 },
    basePrice: 10,
    fixedFee: 3,
    productionDays: 3,
    imageUrl: '',
    shape: 'cylinder',
    mesh: null,
    published: false,
    colors: [{ id: createId('color'), name: 'White', hex: '#f4f4f2', priceDelta: 0 }],
    engraving: { enabled: false, maxLength: 20, maxLines: 1, price: 5, fonts: ['Arial'], colorChoice: false, colorPrice: 3 },
    texture: { enabled: false, price: 5 },
    scaling: defaultScaling({ widthMm: 100, depthMm: 100, heightMm: 100, volumeCm3: 50 }, false),
    createdAt: now,
    updatedAt: now,
  };
}

export function ProductEditorPage() {
  const { productId } = useParams();
  const { getProduct, load, reload } = useProducts();
  const cachedProduct = useRef<Product | null>(null);
  const currentProduct = productId ? getProduct(productId) : undefined;
  if (currentProduct) cachedProduct.current = currentProduct;
  const product = currentProduct ?? (load.status !== 'ready' && cachedProduct.current?.id === productId ? cachedProduct.current : null);

  if (!productId) return <NewProductEditor />;
  if (!product && load.status !== 'ready') return <LoadState load={load} onRetry={() => void reload()} loadingText={t("Loading product…")} />;
  if (!product) return <NotFoundPage message={t("That product doesn't exist.")} />;
  return <ProductEditor key={product.id} initial={product} isNew={false} />;
}

/** A new product is priced with the shop's current rates, which saved products carry themselves. */
function NewProductEditor() {
  const { state, reload } = useAdminData(() => api.getCatalogPricing(), []);
  if (state.status !== 'ready') return <LoadState load={state} onRetry={reload} loadingText={t("Loading pricing…")} />;
  return <ProductEditor initial={{ ...createEmptyProduct(), catalogPricing: state.data }} isNew />;
}

/** The range older products (saved before the scaling setting) offered: everything the printer can print. */
function legacyScaling(model: ModelSpec) {
  if (!modelSizeValid(model)) return defaultScaling(model, true);
  return {
    enabled: true,
    minScale: Math.ceil(minUniformScale(model) * 100 - 1e-9) / 100,
    maxScale: Math.floor(maxUniformScale(model) * 100 + 1e-9) / 100,
  };
}

/**
 * An editable copy. Drafts and the versions they are compared with all pass through here, so the
 * scale range shown for an older product is not an unsaved change.
 */
function editableProduct(product: Product): Product {
  const copy = structuredClone(product);
  return { ...copy, scaling: copy.scaling ?? legacyScaling(copy.model) };
}

function ProductEditor({ initial, isNew }: { initial: Product; isNew: boolean }) {
  const { createProduct, updateProduct, deleteProduct } = useProducts();
  const navigate = useNavigate();
  const location = useLocation();
  const [draft, setDraft] = useState<Product>(() => editableProduct(initial));
  const [base, setBase] = useState<Product>(() => editableProduct(initial));
  const [recovery, setRecovery] = useState<ProductRecovery | null>(null);
  const [recoveryEnabled, setRecoveryEnabled] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [reselectModel, setReselectModel] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Product | null>(null);
  const [saving, setSaving] = useState(false);
  const [descriptionBusy, setDescriptionBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  // Texture images upload immediately; saving waits so the product never misses a finished upload.
  const [textureBusy, setTextureBusy] = useState(false);
  // Slicing results arrive one by one for the model file they were started with.
  const [slicingBusy, setSlicingBusy] = useState(false);
  const pendingEdits = descriptionBusy || imageBusy || modelBusy || textureBusy || slicingBusy;
  const editingBusy = saving || pendingEdits;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const bypassNavigation = useRef(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base) || reselectModel !== null || pendingEdits;
  const pricingDraft = draft.template ? {
    ...draft, model: { ...draft.model, volumeCm3: templateVolumeCm3(draft, draft.template.minCompartments) },
  } : draft;
  function removeRecovery() {
    try { clearRecovery(initial.id); setStorageError(false); } catch { setStorageError(true); }
  }
  useUnsavedProduct(dirty, removeRecovery, bypassNavigation);
  useEffect(() => {
    try { setRecovery(readRecovery(initial.id)); } catch { setStorageError(true); }
  }, [initial.id]);
  useEffect(() => {
    if (!recoveryEnabled || recovery || !dirty) return;
    try {
      writeRecovery(makeRecovery(base, draft, reselectModel));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [recoveryEnabled, recovery, dirty, base, draft, reselectModel]);
  const [savedSnapshot, setSavedSnapshot] = useState<Product | null>(() =>
    (location.state as { message?: string } | null)?.message ? draft : null);
  const [errors, setErrors] = useState<string[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [previewColorId, setPreviewColorId] = useState(initial.colors[0]?.id ?? '');
  const [previewText, setPreviewText] = useState(t("Sample"));
  const [layoutPlateId, setLayoutPlateId] = useState<number | null>(() => includedProductPlates(initial)[0]?.id ?? null);
  /** Texture shown in the live preview: the checker sample, none, or a shop texture id. */
  const [previewTexture, setPreviewTexture] = useState('sample');
  // A newly picked model file is only written to storage on save, so cancelling leaves nothing behind.
  const [pendingModelFile, setPendingModelFile] = useState<File | null>(null);
  // The model card caches the bytes and analysis of the file it last read. Replacing the whole draft
  // remounts it, so a discarded upload can never be reanalyzed into the restored product.
  const [modelSession, setModelSession] = useState(0);
  const resetModelSession = () => setModelSession((session) => session + 1);
  const imageVersion = useRef(0);
  useEffect(() => () => { imageVersion.current++; }, []);

  // The unsaved model is previewed from an object URL; release it when replaced or on leaving.
  const blobUrl = draft.mesh?.url.startsWith('blob:') ? draft.mesh.url : null;
  useEffect(() => () => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }, [blobUrl]);

  const set = <K extends keyof Product>(key: K, value: Product[K]) => setDraft((d) => ({ ...d, [key]: value }));

  /** Functional, because texture uploads finish asynchronously while the admin keeps editing. */
  const updateTexture = (update: (texture: TextureConfig) => TextureConfig) =>
    setDraft((d) => ({ ...d, texture: update(d.texture) }));

  const updateModel = (patch: Partial<ModelSpec>) => setDraft((d) => ({ ...d, model: { ...d.model, ...patch } }));
  /** A new original size (from a model file), with the scale range kept printable for it. */
  const withModel = (d: Product, model: ModelSpec) => ({ model, scaling: fitScaling(d.scaling, model) });
  const updateColor = (id: string, patch: Partial<ColorOption>) =>
    setDraft((d) => ({ ...d, colors: d.colors.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const addColor = () =>
    set('colors', [...draft.colors, { id: createId('color'), name: '', hex: '#888888', priceDelta: 0 }]);

  function toggleFont(font: string, checked: boolean) {
    const fonts = checked
      ? ENGRAVING_FONTS.filter((f) => f === font || draft.engraving.fonts.includes(f))
      : draft.engraving.fonts.filter((f) => f !== font);
    set('engraving', { ...draft.engraving, fonts });
  }

  async function handleImage(file: File | undefined) {
    if (!file) return;
    const version = ++imageVersion.current;
    setImageBusy(true);
    setImageError(null);
    try {
      const imageUrl = await fileToResizedDataUrl(file, 800);
      if (version === imageVersion.current) set('imageUrl', imageUrl);
    } catch (err) {
      if (version === imageVersion.current) setImageError(err instanceof ImageUploadError ? err.message : t("Could not process the image."));
    } finally {
      if (version === imageVersion.current) setImageBusy(false);
    }
  }

  function handleModelLoaded(file: File, format: MeshFormat, analysis: MeshAnalysis) {
    setReselectModel(null);
    const url = URL.createObjectURL(file);
    setPendingModelFile(file);
    setDraft((d) => ({
      ...d,
      // Print variants were sliced from the previous file.
      slicing: undefined,
      rights: d.rights ? { ...d.rights, reviewed: false } : undefined,
      mesh: {
        url,
        format,
        fileName: file.name,
        sizeBytes: file.size,
        triangleCount: analysis.triangleCount,
        parts: analysis.parts.map(({ key, name, color }) => ({ key, name, fileColor: color })),
        plates: analysis.plates.map(({ thumbnail: _thumbnail, ...plate }) => ({ ...plate, parts: plate.parts ?? [] })),
        selectedPlates: analysis.plate === null ? [] : [analysis.plate],
      },
      ...withModel(d, {
        widthMm: analysis.widthMm, depthMm: analysis.depthMm, heightMm: analysis.heightMm,
        volumeCm3: analysis.volumeCm3 > 0 ? analysis.volumeCm3 : d.model.volumeCm3,
      }),
    }));
  }

  /** A different plate means different objects: new size and triangle count. */
  function handlePlateChanged(plates: number[], analysis: MeshAnalysis) {
    setDraft((d) =>
      d.mesh
        ? {
            ...d,
            mesh: {
              ...d.mesh, selectedPlates: plates, triangleCount: analysis.triangleCount,
              plates: analysis.plates.map(({ thumbnail: _thumbnail, ...plate }) => ({
                ...plate,
                parts: plate.parts ?? [],
                decorationLayout: d.mesh?.plates.find((old) => old.id === plate.id)?.decorationLayout,
                engravingRegion: d.mesh?.plates.find((old) => old.id === plate.id)?.engravingRegion,
              })),
              parts: analysis.parts.map(({ key, name, color }) => ({
                key, name: d.mesh?.parts.find((part) => part.key === key)?.name ?? name, fileColor: color,
              })),
            },
            ...withModel(d, {
              widthMm: analysis.widthMm, depthMm: analysis.depthMm, heightMm: analysis.heightMm,
              volumeCm3: analysis.volumeCm3 > 0 ? analysis.volumeCm3 : d.model.volumeCm3,
            }),
          }
        : d,
    );
  }

  function renamePart(key: string, name: string) {
    setDraft((d) =>
      d.mesh ? { ...d, mesh: { ...d.mesh, parts: d.mesh.parts.map((p) => (p.key === key ? { ...p, name } : p)) } } : d,
    );
  }

  function handleModelRemoved() {
    setPendingModelFile(null);
    setReselectModel(null);
    setDraft((d) => ({ ...d, mesh: null, slicing: undefined }));
  }

  /** Keeps plate setups that hold anything; an untouched plate is not stored. */
  function updateSlicing(update: (slicing: PlateSlicing[]) => PlateSlicing[]) {
    setDraft((d) => {
      const next = update(d.slicing ?? []).filter((entry) => entry.variants.length > 0 || entry.support
        || Object.keys(entry.overrides).length > 0 || Object.values(entry.matrix).some((list) => list.length > 0));
      return { ...d, slicing: next.length > 0 ? next : undefined };
    });
  }

  async function handleSave(exitAfterSave = false) {
    if (editingBusy || conflict) return;
    if (reselectModel) {
      setErrors([t('Select the pending model file again, or remove it before saving.')]);
      return;
    }
    const problems = validateProduct(pricingDraft);
    setErrors(problems);
    if (problems.length > 0) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setSaving(true);
    try {
      let mesh = draft.mesh;
      if (pendingModelFile && mesh) {
        // Replace the local preview URL with the uploaded file's permanent one.
        mesh = { ...mesh, url: (await api.uploadModelFile(pendingModelFile)).url };
        if (!mounted.current) return;
        setDraft((current) => ({ ...current, mesh }));
        setPendingModelFile(null);
      }
      const materialProfile = draft.materialProfile && {
        ...draft.materialProfile, finishes: draft.materialProfile.finishes.map((finish) => finish.trim()).filter(Boolean),
      };
      const body = toProductBody({ ...pricingDraft, ...(materialProfile && { materialProfile }), mesh, name: draft.name.trim(), revision: productRevision(base) });
      const saved = isNew ? await createProduct(body) : await updateProduct(draft.id, body);
      if (!mounted.current) return;
      removeRecovery();
      setRecovery(null);
      const next = editableProduct(saved);
      setBase(next);
      setDraft(next);
      setSavedSnapshot(next);
      bypassNavigation.current = true;
      if (exitAfterSave) navigate('/admin', { state: { message: t("Saved “{0}”.", saved.name) } });
      else if (isNew) navigate(`/admin/products/${saved.id}`, { replace: true, state: { message: t("Saved “{0}”.", saved.name) } });
      else bypassNavigation.current = false;
    } catch (err) {
      if (!mounted.current) return;
      setErrors(err instanceof ApiError ? [err.message, ...err.details] : [t("Could not save the product.")]);
      if (err instanceof ApiError && err.status === 409 && !isNew) {
        try {
          const server = await api.getProduct(draft.id);
          if (mounted.current) setConflict(editableProduct(server));
        }
        catch { if (mounted.current) setErrors([err.message, t('Could not load the server version. Retry saving to check the conflict again.')]); }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (saving) return;
    if (!window.confirm(t("Delete \"{0}\"? This cannot be undone.", initial.name))) return;
    setSaving(true);
    try {
      await deleteProduct(initial.id);
      if (!mounted.current) return;
      removeRecovery();
      bypassNavigation.current = true;
      navigate('/admin', { state: { message: t("Deleted “{0}”.", initial.name) } });
    } catch (err) {
      if (!mounted.current) return;
      setErrors([err instanceof ApiError ? err.message : t("Could not delete the product.")]);
    } finally {
      setSaving(false);
    }
  }

  const pricingReady = modelSizeValid(pricingDraft.model);
  const previewColor = draft.colors.find((c) => c.id === previewColorId) ?? draft.colors[0];
  const includedPlates = includedProductPlates(draft);
  const layoutPlate = includedPlates.find((plate) => plate.id === layoutPlateId) ?? includedPlates[0] ?? null;
  const layout = decorationLayoutFor(draft, layoutPlate);
  const previewParts = layoutPlate ? plateParts(draft, layoutPlate) : draft.mesh?.parts ?? [];
  function updateLayout(decorationLayout: DecorationLayout | undefined) {
    setDraft((current) => layoutPlate && current.mesh ? {
      ...current,
      mesh: {
        ...current.mesh,
        plates: current.mesh.plates.map((plate) => plate.id === layoutPlate.id ? { ...plate, decorationLayout } : plate),
      },
    } : { ...current, decorationLayout });
  }
  const lettering = layout?.extrudedText;
  const letteringModel = layoutPlate?.model ?? draft.model;
  function updateLettering(patch: Partial<ExtrudedTextLayout> | null) {
    if (patch === null) {
      const { extrudedText: _removed, ...rest } = layout ?? {};
      updateLayout(Object.keys(rest).length ? rest : undefined);
    } else {
      updateLayout({ ...layout, extrudedText: { ...(lettering ?? defaultExtrudedTextLayout(letteringModel)), ...patch } });
    }
  }
  function renderPlateSelector(label: string) {
    return includedPlates.length > 0 && (
      <Field label={label}>
        <select value={layoutPlate?.id} onChange={(event) => setLayoutPlateId(Number(event.target.value))}>
          {includedPlates.map((plate) => <option key={plate.id} value={plate.id}>{plate.name}</option>)}
        </select>
      </Field>
    );
  }
  const previewTextureOption = draft.texture.options?.find((option) => option.id === previewTexture);
  const previewTextureUrl = !draft.texture.enabled || previewTexture === 'none' ? null
    : previewTextureOption ? resolveAssetUrl(previewTextureOption.url) : SAMPLE_TEXTURE;
  // Show only as many lines as customers will be allowed to enter.
  const previewEngraving = engravingLines(previewText)
    .slice(0, Math.max(1, draft.engraving.maxLines || 1))
    .join('\n');

  return (
    <div className="admin editor">
      <div className="admin__header">
        <div>
          <Link to="/admin" className="muted">{t("← All products")}</Link>
          <h1>{isNew ? t("New product") : t("Edit “{0}”", initial.name)}</h1>
        </div>
        <div className="admin__header-actions">
          {!isNew && (
            <button type="button" className="btn btn--ghost btn--danger" disabled={saving} onClick={() => void handleDelete()}>{t("Delete")}</button>
          )}
          <Link to="/admin" className="btn btn--ghost">{t("Cancel")}</Link>
          <button type="button" className="btn btn--primary" onClick={() => void handleSave()} disabled={editingBusy}>
            {saving ? t("Saving…") : t("Save product")}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => void handleSave(true)} disabled={editingBusy}>{t("Save and exit")}</button>
        </div>
      </div>

      <section className="card" aria-label={t('Unsaved edits')}>
        <p aria-live="polite">{dirty ? t('Unsaved changes — not published.') : t('No unsaved changes.')}</p>
        <label className="checkbox-row">
          <input type="checkbox" checked={recoveryEnabled} onChange={(event) => {
            setRecoveryEnabled(event.target.checked);
            if (!event.target.checked) removeRecovery();
          }} />
          {t('Keep a recovery draft in this browser tab (opt in)')}
        </label>
        {storageError && <p role="alert">{t('Recovery storage is unavailable, invalid or expired. Your in-memory edits are still here.')}</p>}
        {recovery && <div className="banner" role="status">
          <p>{t('A recovery draft is available from revision {0}. Restoring does not publish it.', recovery.baseRevision)}</p>
          <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={() => {
            if (dirty && !window.confirm(t('Replace current unsaved edits with the recovery draft?'))) return;
            // Prices follow the shop's current rates, not those stored with the draft.
            const { catalogPricing } = initial;
            setDraft(editableProduct({ ...recovery.draft, catalogPricing }));
            setBase(editableProduct({ ...recovery.base, catalogPricing }));
            setReselectModel(recovery.reselectModel);
            setPendingModelFile(null);
            resetModelSession();
            setRecoveryEnabled(true);
            setConflict(productRevision(initial) !== recovery.baseRevision ? editableProduct(initial) : null);
            setRecovery(null);
            setErrors([]);
          }}>{t('Restore recovery draft')}</button>
          <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={() => {
            removeRecovery(); setRecovery(null);
          }}>{t('Discard recovery draft')}</button>
        </div>}
        {reselectModel && <div role="alert">
          <p>{t('The pending file “{0}” cannot be recovered. Select it again; no expired file URL is used.', reselectModel)}</p>
          <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={handleModelRemoved}>{t('Remove pending model')}</button>
        </div>}
        {dirty && <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={() => {
          if (!window.confirm(t('Discard all unsaved product changes?'))) return;
          // A reloaded server version is newer than the product this page opened with.
          const latest = productRevision(base) > productRevision(initial) ? base : initial;
          setDraft(editableProduct(latest)); setBase(editableProduct(latest));
          setPendingModelFile(null); setReselectModel(null); setConflict(null); setErrors([]);
          resetModelSession();
          removeRecovery(); setRecovery(null);
        }}>{t('Discard unsaved changes')}</button>}
      </section>
      {conflict && <section className="card banner banner--error" role="alert">
        <h2>{t('Product changed on the server')}</h2>
        <p>{t('Base revision {0}; server revision {1}. Your local edits are retained. Choose explicitly before saving again.', productRevision(base), productRevision(conflict))}</p>
        <div style={{ overflowX: 'auto' }}><table>
          <thead><tr><th>{t('Field')}</th><th>{t('Base')}</th><th>{t('Local draft')}</th><th>{t('Server')}</th></tr></thead>
          <tbody>{productDifferences(base, draft, conflict).map((difference) => <tr key={difference.field}>
            <th scope="row">{difference.field}</th>
            <td><pre>{JSON.stringify(difference.base, null, 2) ?? '—'}</pre></td>
            <td><pre>{JSON.stringify(difference.local, null, 2) ?? '—'}</pre></td>
            <td><pre>{JSON.stringify(difference.server, null, 2) ?? '—'}</pre></td>
          </tr>)}</tbody>
        </table></div>
        <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={() => {
          if (!window.confirm(t('Reload the server version and discard all local edits?'))) return;
          setDraft(structuredClone(conflict)); setBase(structuredClone(conflict));
          setPendingModelFile(null); setReselectModel(null); setConflict(null); setErrors([]);
          resetModelSession();
          removeRecovery(); setRecovery(null);
        }}>{t('Reload server version')}</button>
        <button type="button" className="btn btn--ghost" disabled={editingBusy} onClick={() => {
          if (!window.confirm(t('Reapply the entire local draft over the displayed server version? Server edits may be replaced. Nothing is published until Save.'))) return;
          setDraft((local) => ({ ...local, revision: productRevision(conflict) }));
          setBase(structuredClone(conflict)); setConflict(null); setErrors([]);
        }}>{t('Reapply local draft')}</button>
      </section>}
      {savedSnapshot === draft && <p className="banner banner--success" role="status">{t("Saved “")}{draft.name}”.</p>}
      {errors.length > 0 && (
        <div className="banner banner--error" role="alert">
          <strong>{t("Please fix the following:")}</strong>
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      <fieldset className="editor__layout" disabled={saving}>
        <div className="editor__form">
          <ProductMetadataEditor product={draft} onChange={setDraft} />
          <section className="card">
            <h2>{t("Basic information")}</h2>
            <div className="form-grid">
              <Field label={t("Name")}>
                <input value={draft.name} onChange={(e) => set('name', e.target.value)} required />
              </Field>
              <Field label={t("Category")}>
                <input value={draft.category} onChange={(e) => set('category', e.target.value)} />
              </Field>
              <Field label={t("Material")}>
                <input value={draft.material} onChange={(e) => set('material', e.target.value)} />
              </Field>
              <Field label={t("Preview shape")} hint={t("Used when there's no 3D model file, and for the catalog icon.")}>
                <select value={draft.shape} onChange={(e) => set('shape', e.target.value as PreviewShape)}>
                  {Object.entries(SHAPE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Production time (days)")}>
                <NumberInput min={0} step={1} value={draft.productionDays} onChange={(v) => set('productionDays', v)} />
              </Field>
            </div>
            <DescriptionEditor
              value={draft.description}
              format={draft.descriptionFormat}
              gallery={draft.gallery ?? []}
              imageUrl={draft.imageUrl}
              onImageUrlChange={(imageUrl) => {
                imageVersion.current++;
                setImageBusy(false);
                set('imageUrl', imageUrl);
              }}
              onChange={(description) => setDraft((current) => ({ ...current, description, descriptionFormat: 'html' }))}
              onGalleryChange={(update) => setDraft((current) => ({
                ...current, gallery: typeof update === 'function' ? update(current.gallery ?? []) : update,
              }))}
              onBusyChange={setDescriptionBusy}
              disabled={saving}
            />
            <div className="field" id="product-photo">
              <span id="product-photo-label">{t("Product photo (optional)")}</span>
              <div className="image-field">
                {draft.imageUrl && <img src={resolveAssetUrl(draft.imageUrl)} alt="" />}
                <div>
                  <input
                    disabled={imageBusy}
                    type="url"
                    aria-labelledby="product-photo-label"
                    placeholder={t('https://… or upload a file')}
                    value={draft.imageUrl.startsWith('data:') ? '' : draft.imageUrl}
                    onChange={(e) => set('imageUrl', e.target.value)}
                  />
                  <div className="image-field__actions">
                    <label className="btn btn--small btn--ghost">{t("Upload")}<input disabled={imageBusy} type="file" accept="image/*" hidden onChange={(e) => {
                      void handleImage(e.target.files?.[0]);
                      e.target.value = '';
                    }} />
                    </label>
                    {draft.imageUrl && (
                      <button disabled={imageBusy} type="button" className="btn btn--small btn--ghost btn--danger" onClick={() => set('imageUrl', '')}>{t("Remove")}</button>
                    )}
                  </div>
                  {imageError && <small className="field__help is-error">{imageError}</small>}
                </div>
              </div>
            </div>
            <label className="checkbox">
              <input type="checkbox" checked={draft.published} onChange={(e) => set('published', e.target.checked)} />{t("Published (visible to customers)")}</label>
          </section>

          <ModelFileCard
            key={modelSession}
            disabled={saving || slicingBusy}
            onBusyChange={setModelBusy}
            mesh={draft.mesh}
            currentVolumeCm3={draft.model.volumeCm3}
            onLoaded={handleModelLoaded}
            onRemove={handleModelRemoved}
            onRenamePart={renamePart}
            onPlateChanged={handlePlateChanged}
            onUseVolume={(volumeCm3) => updateModel({ volumeCm3 })}
          />

          <ScalingEditor product={pricingDraft} onScalingChange={(scaling) => set('scaling', scaling)} onModelChange={updateModel} />

          <PrintVariantsEditor key={`variants-${modelSession}`} product={draft} onChange={updateSlicing} onBusyChange={setSlicingBusy} disabled={saving || modelBusy} />

          <section className="card">
            <div className="card__header">
              <h2>{t("Colors")}</h2>
              <button type="button" className="btn btn--small" onClick={addColor}>{t("+ Add color")}</button>
            </div>
            <div className="table-wrap">
              <table className="option-table">
                <thead>
                  <tr>
                    <th>{t("Color")}</th>
                    <th>{t("Name")}</th>
                    <th>{t("Hex")}</th>
                    <th>{t("Price change")}</th>
                    <th aria-label={t("Remove")} />
                  </tr>
                </thead>
                <tbody>
                  {draft.colors.map((color) => (
                    <tr key={color.id}>
                      <td>
                        <input
                          type="color"
                          value={/^#[0-9a-f]{6}$/i.test(color.hex) ? color.hex : '#000000'}
                          onChange={(e) => updateColor(color.id, { hex: e.target.value })}
                          aria-label={t("Pick {0}", color.name || t('color'))}
                        />
                      </td>
                      <td>
                        <input value={color.name} onChange={(e) => updateColor(color.id, { name: e.target.value })} placeholder={t("Ocean Teal")} />
                      </td>
                      <td>
                        <input
                          value={color.hex}
                          onChange={(e) => updateColor(color.id, { hex: e.target.value.trim() })}
                          className="mono"
                          maxLength={7}
                        />
                      </td>
                      <td>
                        <NumberInput step={0.5} value={color.priceDelta} onChange={(priceDelta) => updateColor(color.id, { priceDelta })} />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={t("Remove color {0}", color.name)}
                          onClick={() => set('colors', draft.colors.filter((c) => c.id !== color.id))}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card" aria-label={t("Engraving settings")}>
            <div className="card__header">
              <h2>{t("Engraving")}</h2>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={draft.engraving.enabled}
                  onChange={(e) => set('engraving', { ...draft.engraving, enabled: e.target.checked })}
                  aria-label={t("Enable engraving")}
                />
                <span />
              </label>
            </div>
            {draft.engraving.enabled ? (
              <>
                <div className="form-grid">
                  <Field label={t("Price")}>
                    <NumberInput
                      min={0}
                      step={0.5}
                      value={draft.engraving.price}
                      onChange={(price) => set('engraving', { ...draft.engraving, price })}
                    />
                  </Field>
                  <Field label={t("Max characters")} hint={t("Total for all lines; line breaks don't count.")}>
                    <NumberInput
                      min={1}
                      step={1}
                      value={draft.engraving.maxLength}
                      onChange={(maxLength) => set('engraving', { ...draft.engraving, maxLength })}
                    />
                  </Field>
                  <Field label={t("Max lines")} hint={t("1 = single-line engraving.")}>
                    <NumberInput
                      min={1}
                      max={MAX_ENGRAVING_LINES}
                      step={1}
                      value={draft.engraving.maxLines}
                      onChange={(maxLines) => set('engraving', { ...draft.engraving, maxLines })}
                    />
                  </Field>
                </div>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={draft.engraving.colorChoice}
                    onChange={(e) => set('engraving', { ...draft.engraving, colorChoice: e.target.checked })}
                  />{t("Let customers choose a text color (any of this product's filament colors)")}</label>
                {draft.engraving.colorChoice && (
                  <div className="form-grid engraving-color-settings">
                    <Field
                      label={t("Colored text surcharge")}
                      hint={t("Added when the letters get their own color. Premium filament surcharges apply on top, once per filament.")}
                    >
                      <NumberInput
                        min={0}
                        step={0.5}
                        value={draft.engraving.colorPrice}
                        onChange={(colorPrice) => set('engraving', { ...draft.engraving, colorPrice })}
                      />
                    </Field>
                  </div>
                )}
                <div className="field">
                  <span>{t("Available fonts")}</span>
                  <div className="font-options">
                    {ENGRAVING_FONTS.map((font) => (
                      <label key={font} className="checkbox" style={{ fontFamily: fontStack(font) }}>
                        <input
                          type="checkbox"
                          checked={draft.engraving.fonts.includes(font)}
                          onChange={(e) => toggleFont(font, e.target.checked)}
                        />
                        {font}
                      </label>
                    ))}
                  </div>
                </div>
                {renderPlateSelector(t("Engraving plate"))}
                <DecorationLayoutEditor
                  value={layout}
                  textEnabled
                  textureEnabled={false}
                  onChange={updateLayout}
                />
              </>
            ) : (
              <p className="muted">{t("Customers can't add engraving to this product.")}</p>
            )}
          </section>

          <section className="card" aria-label={t("Picture texture settings")}>
            <div className="card__header">
              <h2>{t("Picture texture")}</h2>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={draft.texture.enabled}
                  onChange={(e) => set('texture', { ...draft.texture, enabled: e.target.checked })}
                  aria-label={t("Enable picture texture")}
                />
                <span />
              </label>
            </div>
            {draft.texture.enabled ? (
              <>
                <Field label={t("Price")} hint={t("Charged once per set for a shop texture or the customer's own picture, embossed into the surface.")}>
                  <NumberInput
                    min={0}
                    step={0.5}
                    value={draft.texture.price}
                    onChange={(price) => updateTexture((texture) => ({ ...texture, price }))}
                  />
                </Field>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={draft.texture.allowCustom !== false}
                    onChange={(e) => updateTexture((texture) => ({ ...texture, allowCustom: e.target.checked }))}
                  />{t("Let customers upload their own picture")}</label>
                <TextureLibraryEditor
                  options={draft.texture.options ?? []}
                  onAdd={(option) => {
                    updateTexture((texture) => ({ ...texture, options: [...(texture.options ?? []), option] }));
                    setPreviewTexture(option.id);
                  }}
                  onChange={(id, patch) => updateTexture((texture) => ({
                    ...texture, options: texture.options?.map((option) => option.id === id ? { ...option, ...patch } : option),
                  }))}
                  onRemove={(id) => updateTexture((texture) => ({
                    ...texture, options: texture.options?.filter((option) => option.id !== id),
                  }))}
                  onMove={(id, direction) => updateTexture((texture) => {
                    const options = [...(texture.options ?? [])];
                    const from = options.findIndex((option) => option.id === id);
                    const to = from + direction;
                    if (from < 0 || to < 0 || to >= options.length) return texture;
                    [options[from], options[to]] = [options[to], options[from]];
                    return { ...texture, options };
                  })}
                  onBusyChange={setTextureBusy}
                />
                {renderPlateSelector(t("Texture plate"))}
                <DecorationLayoutEditor
                  value={layout}
                  textEnabled={false}
                  textureEnabled
                  onChange={updateLayout}
                />
              </>
            ) : (
              <p className="muted">{t("Customers can't add a picture texture to this product.")}</p>
            )}
          </section>

          <section className="card" aria-label={t("3D lettering settings")}>
            <div className="card__header">
              <h2>{t("3D lettering")}</h2>
            </div>
            <p className="muted card__intro">{t("Raised 3D text printed at a fixed point on the model, in the model's color. Customers can change the suggested text and scale its size between 50% and 200%. No extra charge.")}</p>
            {renderPlateSelector(t("Lettering plate"))}
            {lettering ? (
              <>
                <Field label={t("Suggested text")} hint={t("Shown and printed unless the customer changes it. Latin letters, digits and basic punctuation; up to 3 lines.")}>
                  <textarea
                    rows={2}
                    value={lettering.defaultText}
                    maxLength={200}
                    onChange={(e) => updateLettering({ defaultText: e.target.value })}
                  />
                </Field>
                <p className="muted">{t("Position in millimeters at the model's original size, from the center of its footprint: X + is right, Y + is toward the back (the front face is at −depth/2), Z + is up.")}</p>
                <div className="form-grid form-grid--4">
                  <Field label={t("X (mm)")}>
                    <NumberInput step={0.5} value={lettering.x} onChange={(x) => updateLettering({ x })} />
                  </Field>
                  <Field label={t("Y (mm)")}>
                    <NumberInput step={0.5} value={lettering.y} onChange={(y) => updateLettering({ y })} />
                  </Field>
                  <Field label={t("Z (mm)")}>
                    <NumberInput step={0.5} value={lettering.z} onChange={(z) => updateLettering({ z })} />
                  </Field>
                  <Field label={t("Raise depth (mm)")} hint={t("How far the letters stand out.")}>
                    <NumberInput min={EXTRUDED_DEPTH_MM.min} max={EXTRUDED_DEPTH_MM.max} step={0.1} value={lettering.depthMm} onChange={(depthMm) => updateLettering({ depthMm })} />
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label={`${t("Facing rotation")}: ${formatNumber(lettering.rotationDeg)}°`} hint={t("Direction the text faces and is raised toward: 0° the front, 90° the right, ±180° the back.")}>
                    <input type="range" min={-180} max={180} step={5} value={lettering.rotationDeg} aria-label={t("Facing rotation in degrees")}
                      onChange={(e) => updateLettering({ rotationDeg: e.target.valueAsNumber })} />
                  </Field>
                  <Field label={`${t("Tilt")}: ${formatNumber(lettering.tiltDeg)}°`} hint={t("0° stands upright on a side; 90° lies flat, raised upward (e.g. on a lid).")}>
                    <input type="range" min={0} max={90} step={5} value={lettering.tiltDeg} aria-label={t("Tilt in degrees")}
                      onChange={(e) => updateLettering({ tiltDeg: e.target.valueAsNumber })} />
                  </Field>
                </div>
                <div className="form-grid form-grid--4">
                  <Field label={t("Size (mm)")}>
                    <NumberInput min={EXTRUDED_SIZE_MM.min} max={EXTRUDED_SIZE_MM.max} step={0.5} value={lettering.sizeMm} onChange={(sizeMm) => updateLettering({ sizeMm })} />
                  </Field>
                  <Field label={t("Line spacing")} hint={t("As a multiple of the size.")}>
                    <NumberInput min={EXTRUDED_LINE_SPACING.min} max={EXTRUDED_LINE_SPACING.max} step={0.1} value={lettering.lineSpacing} onChange={(lineSpacing) => updateLettering({ lineSpacing })} />
                  </Field>
                  <Field label={t("Horizontal alignment")}>
                    <select value={lettering.horizontalAlign} onChange={(e) => {
                      const horizontalAlign = e.target.value;
                      if (horizontalAlign === 'left' || horizontalAlign === 'center' || horizontalAlign === 'right') updateLettering({ horizontalAlign });
                    }}>
                      <option value="left">{t("Left")}</option><option value="center">{t("Center")}</option><option value="right">{t("Right")}</option>
                    </select>
                  </Field>
                  <Field label={t("Vertical alignment")}>
                    <select value={lettering.verticalAlign} onChange={(e) => {
                      const verticalAlign = e.target.value;
                      if (verticalAlign === 'top' || verticalAlign === 'middle' || verticalAlign === 'bottom') updateLettering({ verticalAlign });
                    }}>
                      <option value="top">{t("Top")}</option><option value="middle">{t("Middle")}</option><option value="bottom">{t("Bottom")}</option>
                    </select>
                  </Field>
                </div>
                <button type="button" className="btn btn--small btn--ghost btn--danger" onClick={() => updateLettering(null)}>{t("Remove 3D lettering")}</button>
              </>
            ) : (
              <button type="button" className="btn btn--small" onClick={() => updateLettering({ defaultText: t("Hello") })}>{t("+ Add 3D lettering")}</button>
            )}
          </section>
        </div>

        <aside className="editor__preview">
          <div className="card">
            <h2>{t("Live preview")}</h2>
            {layoutPlate && <p className="muted">{t("Plate:")} {layoutPlate.name}</p>}
            {(draft.engraving.enabled || draft.texture.enabled) && (
              <p className="muted">{t("The sample text and checker pattern are not saved as customer content.")}</p>
            )}
            {previewColor ? (
              <>
                <ProductPreview
                  shape={draft.shape}
                  color={/^#[0-9a-f]{6}$/i.test(previewColor.hex) ? previewColor.hex : '#888888'}
                  scale={[1, 1, 1]}
                  caption={pricingReady ? t("Original size: {0}", formatDimensions(layoutPlate?.model ?? draft.model)) : undefined}
                  engravingText={draft.engraving.enabled ? previewEngraving : ''}
                  engravingFont={draft.engraving.fonts[0] ?? 'Arial'}
                  textureUrl={previewTextureUrl}
                  decorationLayout={layout}
                  extrudedText={lettering?.defaultText.trim()
                    ? { layout: lettering, text: lettering.defaultText, sizeMm: lettering.sizeMm, modelMm: letteringModel }
                    : null}
                  meshUrl={draft.mesh?.url}
                  meshPlate={layoutPlate?.id ?? draft.mesh?.selectedPlates[0]}
                  className="preview--compact"
                />
                {draft.mesh && draft.mesh.selectedPlates.length > 1 && (
                  <p className="muted">{t("Showing one plate for placement editing. The base price includes all")} {draft.mesh.selectedPlates.length} {t("selected plates.")}</p>
                )}
                {previewParts.length > 0 ? (
                  <p className="muted">{t("Showing the colors from the model file, as customers first see them.")}</p>
                ) : (
                  <div className="form-grid">
                    <Field label={t("Color")}>
                      <select value={previewColor.id} onChange={(e) => setPreviewColorId(e.target.value)}>
                        {draft.colors.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name || t("(unnamed)")}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                )}
                {draft.engraving.enabled && (
                  <Field label={t("Sample engraving")}>
                    {draft.engraving.maxLines > 1 ? (
                      <textarea
                        rows={Math.min(draft.engraving.maxLines, MAX_ENGRAVING_LINES)}
                        value={previewText}
                        onChange={(e) => setPreviewText(e.target.value)}
                      />
                    ) : (
                      <input value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
                    )}
                  </Field>
                )}
                {draft.texture.enabled && (
                  <Field label={t("Preview texture")}>
                    <select value={previewTextureOption?.id ?? (previewTexture === 'none' ? 'none' : 'sample')}
                      onChange={(event) => setPreviewTexture(event.target.value)}>
                      <option value="sample">{t("Checker sample")}</option>
                      {(draft.texture.options ?? []).map((option, index) => (
                        <option key={option.id} value={option.id}>{option.name.trim() || t("Texture {0}", index + 1)}</option>
                      ))}
                      <option value="none">{t("No texture")}</option>
                    </select>
                  </Field>
                )}
              </>
            ) : (
              <p className="muted">{t("Add at least one color to see the preview.")}</p>
            )}
          </div>
        </aside>
      </fieldset>
    </div>
  );
}
