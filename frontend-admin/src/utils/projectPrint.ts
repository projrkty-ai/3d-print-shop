import { catalogPricing } from '../../../shared/domain/utils/pricing';
import { printMeasurements, projectAsProduct as asProduct } from '../../../shared/domain/utils/projectPrint';
import { t } from '../i18n';
import type { PricingSettings, Product, ProjectProduct } from '../types';
import { includedProductPlates } from './meshPlates';
import { chosenVariant, slicingErrors } from './printVariants';
import { priceProject, setPrice } from './projectPricing';
import { scalingErrors } from './scaling';
import { AXES } from './sizing';

/** The print file, its size, scaling and print variants of a Print on Demand product (what the admin edits together). */
export type ProjectPrintSetup = Pick<ProjectProduct, 'mesh' | 'model' | 'slicing' | 'scaling'>;

/**
 * A Print on Demand product with the edited setup in the shape of a catalog product, so the catalog's
 * slicing and scaling editors work for it. The shop's rates price the variants.
 */
export function projectAsProduct(product: Pick<ProjectProduct, 'id' | 'title' | 'published' | 'createdAt' | 'updatedAt'>, setup: ProjectPrintSetup, pricing: PricingSettings | null): Product {
  const { mesh, model, slicing, scaling } = setup;
  return { ...asProduct({ ...product, mesh, model, slicing, scaling }), ...(pricing && { catalogPricing: catalogPricing(pricing) }) };
}

/**
 * One set's price (without handling) with the default print variants at `scale`, or null while a
 * plate has none: every plate's print time and filament at that scale, priced together.
 */
export function defaultSetPrice(product: Product, pricing: PricingSettings, scale: number): number | null {
  const included = includedProductPlates(product);
  const plates = (included.length > 0 ? included : [null]).flatMap((plate) => {
    const variant = chosenVariant(product, plate, {});
    return variant ? [{ plate, variant }] : [];
  });
  if (plates.length < Math.max(1, included.length)) return null;
  return setPrice(priceProject(printMeasurements({ scale, plates }), pricing));
}

/** Problems with the print setup (empty when it can be saved); the server checks the same. */
export function projectPrintErrors(product: Product, setup: ProjectPrintSetup): string[] {
  const errors: string[] = [];
  if (setup.mesh && !(setup.model && AXES.every((axis) => Number.isFinite(setup.model![axis]) && setup.model![axis] > 0))) {
    errors.push(t("The print file needs its size: load it again."));
  }
  if (setup.scaling?.enabled && !setup.mesh) errors.push(t("Scaling needs a print file."));
  return [...errors, ...scalingErrors(product), ...slicingErrors(product)];
}
