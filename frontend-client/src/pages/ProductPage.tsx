import { t } from '../i18n';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { DimensionsInput } from '../components/customization/DimensionsInput';
import { SurfaceOptions } from '../components/customization/SurfaceOptions';
import { LazyProductPreview as ProductPreview } from '../components/LazyProductPreview';
import { MAX_QUANTITY } from '../config';
import { useCart } from '../store/CartContext';
import { useFavorites } from '../store/FavoritesContext';
import { useProducts } from '../store/ProductsContext';
import { useProductDraft } from '../store/useProductDraft';
import type { CartItem, Customization, Product, SurfaceCustomization } from '../types';
import {
  customizationSurfaces, extrudedTextChoice, normalizeCustomizationWithReport, normalizeCustomizationText, patchCustomizationSurface,
} from '../utils/customization';
import { summarizeConfiguration } from '../utils/orderLines';
import { calculatePrice, engravingColor, formatPrice, sizePrice } from '../utils/pricing';
import { formatDimensions, previewScale, roundMm } from '../utils/sizing';
import { nearestAllowed, printScale, productDimensionsError, scaleRange, scalingEnabled } from '../utils/scaling';
import { customizationEngravingErrors, customizationExtrudedTextErrors } from '../utils/validation';
import { LoadState } from '../components/LoadState';
import { NotFoundPage } from './NotFoundPage';
import { includedProductPlates } from '../utils/meshPlates';
import { decorationLayoutFor } from '../utils/decorationLayout';
import { ProductDescription } from '../components/ProductDescription';
import { SavedConfigurations } from '../components/SavedConfigurations';
import { ProductReviews } from '../components/ProductReviews';
import { ShareConfiguration } from '../components/ShareConfiguration';
import { useConfigurationHistory } from '../store/useConfigurationHistory';
import { PlateAppearanceCopy } from '../components/PlateAppearanceCopy';
import { BatchPersonalization } from '../components/BatchPersonalization';
import { createId } from '../utils/ids';
import { AdvancedProductOptions, physicalAssetUrl } from '../components/AdvancedProductOptions';
import { configurationFeatureErrors } from '../../../shared/domain/utils/productFeatures';
import { repairFieldLabel, repairValueLabel } from '../utils/repairLabels';
import { appliedTextureUrl } from '../utils/texture';

/** Choices that change with every key press or slider step: one undo step per edit. */
const CONTINUOUS_CHOICES = ['engravingText', 'extrudedText', 'extrudedSizeMm'];

export function ProductPage() {
  const { productId } = useParams();
  const [params] = useSearchParams();
  const { items = [] } = useCart();
  const { getProduct, load, reload } = useProducts();
  const product = productId ? getProduct(productId) : undefined;

  if (load.status !== 'ready') return <LoadState load={load} onRetry={() => void reload()} loadingText={t("Loading product…")} />;
  if (!product || !product.published) {
    return <NotFoundPage message={t("This product doesn't exist or is no longer available.")} />;
  }
  // Each product initializes from its own saved browser draft.
  const editId = params.get('edit');
  const editing = editId ? items.find((item) => item.id === editId && item.productId === product.id) : undefined;
  if (editId && !editing) return <NotFoundPage message={t("This cart item is no longer available.")} />;
  return <ProductConfigurator key={`${product.id}:${editId ?? 'draft'}`} product={product} editing={editing} />;
}

function ProductConfigurator({ product, editing }: { product: Product; editing?: CartItem }) {
  const { addItem, addItems, replaceItem, items = [] } = useCart();
  const { products = [] } = useProducts();
  const { ids: favorites, toggle: toggleFavorite, persistenceError: favoritesError } = useFavorites();
  const { draft, setDraft: commitDraft, quantity, setQuantity, persistenceError, repairs, setRepairs, oldPrice, forgetPrice } = useProductDraft(product, editing);
  const history = useConfigurationHistory(draft, commitDraft);
  const setDraft = history.change;
  const [added, setAdded] = useState(false);
  useEffect(() => {
    const changes = normalizeCustomizationWithReport(product, draft).changes;
    if (changes.length) setRepairs(changes);
  }, [product]); // Catalog refreshes must also trigger review.

  if (product.colors.length === 0) {
    return <NotFoundPage message={t("This product is not configured for sale yet.")} />;
  }

  const customization = normalizeCustomizationWithReport(product, draft).customization;
  const needsReview = repairs.length > 0;
  const color = product.colors.find((c) => c.id === customization.colorId)!;
  const textColor = engravingColor(product, customization);
  // Multi-color model files: each part shows its chosen filament, or its color from the file.
  const parts = product.mesh?.parts ?? [];
  const includedPlates = includedProductPlates(product);
  const surfaces = customizationSurfaces(product, customization);
  const partChoices = parts.map((part) => {
    const filament = product.colors.find((c) => c.id === customization.partColors[part.key]);
    return { part, colorName: filament?.name ?? t("Original"), colorHex: filament?.hex ?? part.fileColor };
  });
  const dimensionError = productDimensionsError(product, customization.dimensions);
  const engravingErrors = customizationEngravingErrors(product, customization);
  const extrudedErrors = customizationExtrudedTextErrors(product, customization);
  const advancedErrors = configurationFeatureErrors(product, customization, new Map(products.map((entry) => [entry.id, entry])), (message) => t(message));
  const hasErrors = !!dimensionError || engravingErrors.length > 0 || extrudedErrors.length > 0 || advancedErrors.length > 0;
  /** The lettering drawn on a surface, with the model size its placement refers to. */
  const letteringFor = (choices: SurfaceCustomization, plate?: (typeof includedPlates)[number]) => {
    const choice = extrudedTextChoice(decorationLayoutFor(product, plate), choices);
    return choice && { layout: choice.lettering, text: choice.text, sizeMm: choice.sizeMm, modelMm: plate?.model ?? product.model };
  };
  // No price while the size is invalid (e.g. a field is empty or over the build volume).
  const calculated = dimensionError ? null : calculatePrice(product, customization);
  // Unfinished fields, such as a cleared compartment count, have no price yet.
  const breakdown = calculated && Number.isFinite(calculated.unitPrice) ? calculated : null;
  // Keep the preview steady while the customer is mid-way through typing a size.
  const shownDimensions = nearestAllowed(product, customization.dimensions);
  const scale = previewScale(product.model, shownDimensions);
  // Print variant prices follow the size the customer entered (none while it is invalid).
  const printSize = dimensionError ? null : printScale(product, customization.dimensions);

  const update = (patch: Partial<Customization>) => {
    const keys = Object.keys(patch);
    const group = keys.length === 1 && ['dimensions', ...CONTINUOUS_CHOICES].includes(keys[0]) ? `root:${keys[0]}` : '';
    setDraft((prev) => ({ ...prev, ...patch }), group);
    setAdded(false);
  };

  function updatePlate(id: number, patch: Partial<SurfaceCustomization>) {
    const keys = Object.keys(patch);
    setDraft((previous) => patchCustomizationSurface(product, previous, id, patch),
      keys.length === 1 && CONTINUOUS_CHOICES.includes(keys[0]) ? `plate:${id}:${keys[0]}` : '');
    setAdded(false);
  }

  function handleAddToCart() {
    if (!breakdown || hasErrors || needsReview) return;
    const item = {
      productId: product.id,
      productName: product.name,
      customization: normalizeCustomizationText(customization),
      ...summarizeConfiguration(product, customization),
      unitPrice: breakdown.unitPrice,
      quantity,
      ...(editing?.batchId && { batchId: editing.batchId }),
    };
    if (editing) replaceItem(editing.id, item);
    else addItem(item);
    setAdded(true);
  }
  function restore(saved: Customization, savedQuantity: number) {
    const result = normalizeCustomizationWithReport(product, saved);
    setRepairs(result.changes);
    forgetPrice();
    setDraft(saved);
    setQuantity(savedQuantity);
    setAdded(false);
  }

  return (
    <div className="product product--description">
      {persistenceError && <p className="banner banner--warning product__banner" role="alert">{persistenceError}</p>}
      {favoritesError && <p className="banner banner--warning product__banner" role="alert">{favoritesError}</p>}

      <section className="product__information" aria-label={t("Product description")}>
        <nav className="breadcrumbs">
          <Link to="/">{t("Shop")}</Link> / <span>{product.category}</span>
        </nav>
        <h1>{product.name}</h1>
        <button type="button" className="btn btn--ghost" aria-pressed={favorites.includes(product.id)}
          onClick={() => toggleFavorite(product.id)}>
          {favorites.includes(product.id) ? t('Remove from favorites') : t('Add to favorites')}
        </button>
        <ProductDescription product={product} />
        <ul className="product__facts">
          <li><strong>{t("Material:")}</strong> {product.material}</li>
          <li><strong>{t("Ships in:")}</strong> {t('{count} business days', { count: product.productionDays })}</li>
        </ul>
      </section>

      <div className="product__details" aria-label={t("Order configuration")}>
        <div className="configurator-history">
          <button type="button" className="btn btn--ghost" disabled={!history.canUndo} onClick={() => { history.undo(); setAdded(false); }}>{t("Undo")}</button>
          <button type="button" className="btn btn--ghost" disabled={!history.canRedo} onClick={() => { history.redo(); setAdded(false); }}>{t("Redo")}</button>
          {editing && <Link to="/cart" className="btn btn--ghost">{t("Cancel editing")}</Link>}
        </div>
        {repairs.length > 0 && <section className="banner banner--warning" aria-label={t("Review repaired configuration")}>
          <h2>{t("Review repaired configuration")}</h2>
          <ul>{repairs.map((repair, index) => <li key={index}>
            {repair.plateId === null ? product.name : includedPlates.find((plate) => String(plate.id) === repair.plateId)?.name ?? `${t("Plate")} ${repair.plateId}`}
            {' · '}{repairFieldLabel(repair)}: {repairValueLabel(product, repair, repair.before)}
            {' → '}{repairValueLabel(product, repair, repair.after)}
          </li>)}</ul>
          <p>{t("Updated unit price")}: {breakdown ? formatPrice(breakdown.unitPrice) : '—'}
            {oldPrice !== null && breakdown ? ` (${t("Price difference")}: ${formatPrice(breakdown.unitPrice - oldPrice)})` : ` · ${t("Previous price unavailable; review the current price before accepting.")}`}</p>
          <label><input type="checkbox" checked={false} onChange={(event) => {
            if (event.target.checked) { setRepairs([]); commitDraft(customization); }
          }} /> {t("I acknowledge these repaired choices and the current price.")}</label>
        </section>}
        {!editing && <>
        <SavedConfigurations productId={product.id} customization={draft} quantity={quantity}
          onRestore={restore} />
        <ShareConfiguration productId={product.id} customization={customization} quantity={quantity}
          canShare={!hasErrors}
          onRestore={restore} />
        </>}
        <PlateAppearanceCopy product={product} value={customization} onApply={(next) => { setDraft(next); setAdded(false); }} />
        <AdvancedProductOptions product={product} customization={customization} onChange={update} />
        {advancedErrors.length > 0 && <ul role="alert">{advancedErrors.map((error) => <li key={error}>{error}</li>)}</ul>}
        <p className="product__price">{breakdown ? formatPrice(breakdown.unitPrice) : '—'}</p>
        {product.catalogPricing && <p className="muted">{t("Handling fee per order")}: {formatPrice(product.catalogPricing.handlingFee)}</p>}
        <div className="product__media product__media--plates">
        {includedPlates.length === 0 ? <ProductPreview
          shape={product.shape}
          meshUrl={product.template ? physicalAssetUrl(product, { ...customization, dimensions: shownDimensions }, 'stl') : product.mesh?.url}
          meshPlates={product.mesh?.selectedPlates}
          partColors={Object.fromEntries(partChoices.map(({ part, colorHex }) => [part.key, colorHex]))}
          color={color.hex}
          engravingColor={textColor?.hex ?? null}
          scale={product.template ? [1, 1, 1] : scale}
          caption={formatDimensions(shownDimensions)}
          engravingText={customization.engravingText}
          engravingFont={customization.engravingFont}
          textureUrl={appliedTextureUrl(product, customization)}
          decorationLayout={decorationLayoutFor(product)}
          extrudedText={letteringFor(customization)}
        /> : surfaces.map(({ plate, choices, parts: localParts }) => {
          if (!plate) return null;
          const plateColor = product.colors.find((option) => option.id === choices.colorId)!;
          const caption = plate.model ? formatDimensions({
            widthMm: roundMm(plate.model.widthMm * scale[0]),
            depthMm: roundMm(plate.model.depthMm * scale[2]),
            heightMm: roundMm(plate.model.heightMm * scale[1]),
          }) : undefined;
          return (
            <section key={plate.id} className="plate-configurator card" aria-label={t("Configure plate: {value0}", { value0: plate.name })}>
              <h2>{plate.name}</h2>
              <p className="muted">{t('{count} objects', { count: plate.objectCount })} {t("· Included in the set")}</p>
              <ProductPreview
                shape={product.shape}
                meshUrl={product.mesh?.url}
                meshPlate={plate.id}
                partColors={Object.fromEntries(localParts.map((part) => [
                  part.key, product.colors.find((color) => color.id === choices.partColors[part.key])?.hex ?? part.fileColor,
                ]))}
                color={plateColor.hex}
                engravingColor={engravingColor(product, choices)?.hex ?? null}
                scale={scale}
                caption={caption}
                engravingText={choices.engravingText}
                engravingFont={choices.engravingFont}
                textureUrl={appliedTextureUrl(product, choices)}
                decorationLayout={decorationLayoutFor(product, plate)}
                extrudedText={letteringFor(choices, plate)}
              />
              <SurfaceOptions
                product={product}
                parts={localParts}
                value={choices}
                error={engravingErrors.find((error) => error.plateId === plate.id)?.message ?? null}
                decorationLayout={decorationLayoutFor(product, plate)}
                extrudedError={extrudedErrors.find((error) => error.plateId === plate.id)?.message ?? null}
                onChange={(patch) => updatePlate(plate.id, patch)}
                perSet
                plate={plate}
                printScale={printSize}
              />
            </section>
          );
        })}
        </div>

        <section className="configurator" aria-label={t("Personalize your print")}>
          <h2>{t("Personalize")}</h2>
          {includedPlates.length > 0 && (
            <p className="muted">
              {t('Scale applies to all {value0} included plates together.', { value0: includedPlates.length })}{' '}
              {t("Size is the maximum extent on each axis across the set. Configure colors, text and texture in each plate's panel. Engraving, colored engraving and picture texture surcharges are each charged once per set, not per plate.")}
            </p>
          )}
          {scalingEnabled(product) ? (
            <DimensionsInput
              model={product.model}
              value={customization.dimensions}
              error={dimensionError}
              onChange={(dimensions) => update({ dimensions })}
              priceLabel={(dims) => formatPrice(sizePrice(product, dims, customization).amount)}
              range={scaleRange(product)}
            />
          ) : (
            <p className="fixed-size">
              <strong>{t("Size")}:</strong> {formatDimensions(product.model)} <span className="muted">{t("(printed at the original size)")}</span>
            </p>
          )}
          {includedPlates.length === 0 && (
            <SurfaceOptions
              product={product}
              parts={parts}
              value={customization}
              error={engravingErrors[0]?.message ?? null}
              decorationLayout={decorationLayoutFor(product)}
              extrudedError={extrudedErrors.find((error) => error.plateId === null)?.message ?? null}
              onChange={update}
              printScale={printSize}
            />
          )}
        </section>

        <section className="summary" aria-label={t("Price summary")}>
          {breakdown ? (
            <table className="summary__lines">
              <tbody>
                {breakdown.lines.map((line) => (
                  <tr key={line.label}>
                    <td>
                      {line.label}
                      {line.note && <small className="summary__note">{line.note}</small>}
                    </td>
                    <td>{formatPrice(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>{t("Total")}{quantity > 1 && ` (${quantity} × ${formatPrice(breakdown.unitPrice)})`}</td>
                  <td>{formatPrice(breakdown.unitPrice * quantity)}</td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <p className="summary__invalid">{t("Enter a valid print size to see the price.")}</p>
          )}

          <div className="summary__actions">
            <label className="quantity">
              <span>{t("Qty")}</span>
              <input
                type="number"
                min={1}
                max={MAX_QUANTITY}
                value={quantity}
                onChange={(e) => {
                  const q = e.target.valueAsNumber;
                  setQuantity(Number.isFinite(q) ? Math.min(MAX_QUANTITY, Math.max(1, Math.round(q))) : 1);
                  setAdded(false);
                }}
              />
            </label>
            <button
              type="button"
              className="btn btn--primary btn--large"
              onClick={handleAddToCart}
              disabled={!breakdown || hasErrors || needsReview || (!editing && items.length >= 50)}
            >
              {editing ? t("Update cart item") : t("Add to cart")}
            </button>
          </div>
          {added && (
            <p className="banner banner--success" role="status">
              {editing ? t("Cart item updated.") : t("Added to your cart.")} <Link to="/cart">{t("View cart →")}</Link>
            </p>
          )}
        </section>
        {!editing && <BatchPersonalization product={product} value={customization} availableLines={50 - items.length}
          blocked={needsReview || hasErrors}
          onAdd={(values) => {
            const batchId = createId('batch');
            addItems(values.map((choices) => ({
              productId: product.id, productName: product.name, customization: choices,
              ...summarizeConfiguration(product, choices), unitPrice: calculatePrice(product, choices).unitPrice,
              quantity: 1, batchId,
            })));
            setAdded(true);
          }} />}
        <ProductReviews productId={product.id} />
      </div>
    </div>
  );
}
