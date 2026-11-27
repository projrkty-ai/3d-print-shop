import { plateConfigurationLabel, objectCountLabel, layoutNumber, layoutAlignment } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { fontStack } from '@app/config';
import type { CartItem, SurfaceCustomization } from '@app/types';
import { configuredItemSurfaces, type ConfiguredItem, type ConfiguredItemSurface } from '@app/utils/customization';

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

/** Color thumbnail, overlaid with the customer's texture picture if there is one. */
export function ItemSwatch({ item }: { item: ConfiguredItem }) {
  const surfaces = configuredItemSurfaces(item);
  const textureDataUrl = surfaces.find((surface) => surface.textureDataUrl)?.textureDataUrl;
  return (
    <div className="cart-item__swatch" style={{ background: swatchBackground(surfaces) }}>
      {textureDataUrl && <img src={textureDataUrl} alt={t("Custom texture")} />}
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

function AppearanceDetails({ appearance, choices }: { appearance: ConfiguredItemSurface['appearance']; choices: SurfaceCustomization }) {
  const { engravingText, engravingFont, textureDataUrl } = choices;
  return (
    <>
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
      {textureDataUrl && (
        <>
          <dt>{t("Texture")}</dt>
          <dd>
            {t("Custom picture")}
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
