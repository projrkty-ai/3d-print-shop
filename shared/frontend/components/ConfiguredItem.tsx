import { useEffect, useMemo, useState } from 'react';
import {
  configuredPrintLabel, layoutAlignment, layoutNumber, objectCountLabel, plateConfigurationLabel, printVariantFacts, printVariantHeading, shopTextureLabel,
} from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { fontStack } from '@app/config';
import type { CartItem, PrintVariantSummary, Product, SurfaceCustomization } from '@app/types';
import { configuredModel } from '@app/utils/configuredRender';
import { configuredItemSurfaces, extrudedTextChoice, type ConfiguredItem, type ConfiguredItemSurface } from '@app/utils/customization';
import { orderedTextureUrl } from '@app/utils/texture';

/** Solid color, or diagonal bands of each part's color for multi-color prints. */
function swatchBackground(surfaces: ConfiguredItemSurface[]): string {
  const colors = surfaces.flatMap(({ appearance }) =>
    appearance.parts?.map((part) => part.colorHex) ?? [appearance.colorHex],
  );
  if (colors.length === 1) return colors[0];
  const band = 100 / colors.length;
  const stops = colors.map((color, i) => `${color} ${i * band}% ${(i + 1) * band}%`);
  return `linear-gradient(135deg, ${stops.join(', ')})`;
}

const canRenderModels = () => typeof window !== 'undefined' && 'WebGLRenderingContext' in window;

/**
 * Picture of the configured print — its model in the chosen colors with the engraving and texture —
 * rendered off-screen. Shows the color swatch while rendering, for parametric templates (their geometry
 * depends on the chosen compartments), or when the product no longer exists.
 */
export function ItemThumbnail({ item, product, onOpen }: { item: ConfiguredItem; product?: Product; onOpen?: () => void }) {
  const model = useMemo(() => (product && !product.template && canRenderModels() ? configuredModel(item, product) : null), [item, product]);
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    setImage(null);
    if (!model) return;
    let cancelled = false;
    import('@app/utils/modelThumbnail')
      .then(({ configuredThumbnail }) => configuredThumbnail(model))
      .then((rendered) => !cancelled && setImage(rendered))
      .catch((error: unknown) => console.warn('Could not render the configured print', error));
    return () => { cancelled = true; };
  }, [model]);
  const picture = image
    ? <div className="cart-item__swatch cart-item__swatch--model"><img src={image} alt={configuredPrintLabel()} /></div>
    : <ItemSwatch item={item} />;
  return onOpen ? (
    <button type="button" className="item-thumbnail__open" onClick={onOpen} aria-label={t("Show the configured print in 3D")}>
      {picture}
    </button>
  ) : picture;
}

/** Color thumbnail, overlaid with the first applied texture (shop texture or customer picture). */
export function ItemSwatch({ item }: { item: ConfiguredItem }) {
  const surfaces = configuredItemSurfaces(item);
  const textureUrl = surfaces.map(({ appearance, choices }) => orderedTextureUrl(appearance, choices)).find(Boolean);
  return (
    <div className="cart-item__swatch" style={{ background: swatchBackground(surfaces) }}>
      {textureUrl && <img src={textureUrl} alt={t("Texture")} />}
    </div>
  );
}

/** Size, colors, engraving and texture as a definition list. */
export function ConfigurationDetails({ item }: { item: ConfiguredItem & Pick<CartItem, 'sizeLabel'> }) {
  const surfaces = configuredItemSurfaces(item);
  const plateSurfaces = surfaces.filter((surface) => surface.plate !== null);
  return (
    <dl className="config-details">
      <dt>{t("Size")}</dt>
      <dd>{item.sizeLabel}</dd>
      {plateSurfaces.length > 0 && (
        <>
          <dt>{t("Included plates")}</dt>
          <dd>
            {plateSurfaces.map(({ plate, appearance, choices }) => plate && (
              <section key={plate.id} aria-label={plateConfigurationLabel(plate.name)}>
                <h4>{plate.name} ({objectCountLabel(plate.objectCount)})</h4>
                <dl className="config-details">
                  <AppearanceDetails appearance={appearance} choices={choices} />
                </dl>
              </section>
            ))}
          </dd>
        </>
      )}
      {plateSurfaces.length === 0 && (
        <AppearanceDetails appearance={surfaces[0].appearance} choices={surfaces[0].choices} />
      )}
    </dl>
  );
}

/** How it is printed. Slicer presets, supports and overrides are only in what the shop's own API reads return. */
function PrintVariantDetails({ variant }: { variant: PrintVariantSummary }) {
  return (
    <>
      <dt>{printVariantHeading()}</dt>
      <dd className="config-details__variant">
        {variant.label}
        <small className="muted">
          {printVariantFacts(variant)}
          {variant.presets && <><br />{variant.presets.printer} · {variant.presets.process} · {variant.presets.filament}</>}
          {variant.support !== undefined && <><br />{variant.support ? t("With supports") : t("Without supports")}</>}
          {variant.overrides && Object.keys(variant.overrides).length > 0 && (
            <><br />{Object.entries(variant.overrides).map(([key, value]) => `${key} = ${value}`).join('; ')}</>
          )}
        </small>
      </dd>
    </>
  );
}

function AppearanceDetails({ appearance, choices }: { appearance: ConfiguredItemSurface['appearance']; choices: SurfaceCustomization }) {
  const { engravingText, engravingFont } = choices;
  const textureUrl = orderedTextureUrl(appearance, choices);
  const lettering = extrudedTextChoice(appearance.decorationLayout, choices);
  return (
    <>
      {appearance.printVariant && <PrintVariantDetails variant={appearance.printVariant} />}
      {appearance.parts ? (
        <>
          <dt>{t("Colors")}</dt>
          <dd>
            <ul className="cart-item__parts">
              {appearance.parts.map((part, i) => (
                <li key={i}>
                  <span className="cart-item__dot" style={{ background: part.colorHex }} />
                  {part.name}: {part.colorName}
                </li>
              ))}
            </ul>
          </dd>
        </>
      ) : (
        <>
          <dt>{t("Color")}</dt>
          <dd>{appearance.colorName}</dd>
        </>
      )}
      {engravingText && (
        <>
          <dt>{t("Engraving")}</dt>
          <dd>
            <span className="cart-item__engraving" style={{ fontFamily: fontStack(engravingFont) }}>
              “{engravingText}”
            </span>
            {appearance.engravingColor && (
              <div>
                <span className="cart-item__dot" style={{ background: appearance.engravingColor.hex }} />
                {t("in")} {appearance.engravingColor.name}
              </div>
            )}
            {appearance.decorationLayout?.text && (
              <small className="muted">
                {t("Anchor")} {layoutNumber(appearance.decorationLayout.text.centerX)}% / {layoutNumber(appearance.decorationLayout.text.centerY)}% ·{' '}
                {layoutAlignment(appearance.decorationLayout.text.horizontalAlign)} / {layoutAlignment(appearance.decorationLayout.text.verticalAlign)}
              </small>
            )}
          </dd>
        </>
      )}
      {lettering && (
        <>
          <dt>{t("3D lettering")}</dt>
          <dd>
            <span className="cart-item__engraving">“{lettering.text}”</span> · {layoutNumber(lettering.sizeMm)} mm
          </dd>
        </>
      )}
      {textureUrl && (
        <>
          <dt>{t("Texture")}</dt>
          <dd>
            <img className="config-details__texture" src={textureUrl} alt="" />
            {appearance.texture?.source === 'library'
              ? shopTextureLabel(appearance.texture.name)
              : t("Custom picture")}
            {appearance.decorationLayout?.texture && (
              <small className="muted">
                {' '}{t("Center")} {layoutNumber(appearance.decorationLayout.texture.centerX)}% / {layoutNumber(appearance.decorationLayout.texture.centerY)}% ·{' '}
                {layoutNumber(appearance.decorationLayout.texture.width)}% × {layoutNumber(appearance.decorationLayout.texture.height)}%
              </small>
            )}
          </dd>
        </>
      )}
    </>
  );
}
