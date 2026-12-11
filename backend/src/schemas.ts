import { z } from 'zod';
import { t } from './i18n';
import { MAX_QUANTITY } from './domain/config';
import { ORDER_STATUSES, type Customization, type OrderInput, type Product } from './domain/types';
import { isTrackingUrl } from '../../shared/domain/utils/trackingUrl';

/**
 * Request schemas. They check structure and types; business rules (e.g. a fixed fee no
 * higher than the base price) are checked by the shared `validateProduct`, so the admin UI
 * and the API report the same problems.
 */

const id = z.string().trim().min(1).max(120);
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const shortText = (max: number) => z.string().max(max);
const listLimit = (max: number) => z.string().trim().regex(/^\d+$/).transform(Number)
  .pipe(z.number().int().positive()).transform((value) => Math.min(max, value)).default(max);
const priceFilter = z.string().trim().min(1).transform(Number).pipe(z.number().nonnegative()).optional();

export const productListQuery = z.object({
  limit: listLimit(100), cursor: id.optional(), search: shortText(200).optional(),
  category: shortText(80).optional(), published: z.enum(['true', 'false']).optional(),
  minPrice: priceFilter, maxPrice: priceFilter,
  engraving: z.enum(['true', 'false']).optional(), texture: z.enum(['true', 'false']).optional(),
  sort: z.enum(['featured', 'name', 'price-asc', 'price-desc']).default('featured'),
}).refine((query) => query.minPrice === undefined || query.maxPrice === undefined || query.minPrice <= query.maxPrice);

export const orderListQuery = z.object({
  limit: listLimit(500), cursor: id.optional(), search: shortText(200).optional(),
  status: z.enum(ORDER_STATUSES).optional(), view: z.literal('summary').optional(),
});

const meshPart = z.object({ key: z.string().max(200), name: shortText(80), fileColor: hexColor });
const surfacePoint = { centerX: z.number().min(0).max(100), centerY: z.number().min(0).max(100) };
const decorationLayout = z.object({
  text: z.object({
    ...surfacePoint,
    horizontalAlign: z.enum(['left', 'center', 'right']),
    verticalAlign: z.enum(['top', 'middle', 'bottom']),
  }).optional(),
  texture: z.object({
    ...surfacePoint, width: z.number().min(1).max(100), height: z.number().min(1).max(100),
  }).optional(),
});
const engravingRegion = z.object({
  widthMm: z.number().positive(), heightMm: z.number().positive(), minLetterMm: z.number().positive(),
  evidence: shortText(2000), blocking: z.boolean(),
});

const productFields = {
  revision: z.number().int().positive().optional(),
  engravingRegion: engravingRegion.optional(),
  template: z.object({
    kind: z.literal('organizer'), version: z.number().int().positive(),
    minCompartments: z.number().int().min(1).max(20), maxCompartments: z.number().int().min(1).max(20),
    wallMm: z.number().min(0.8),
  }).optional(),
  materialProfile: z.object({
    name: shortText(120), reviewedAt: shortText(100), evidence: shortText(2000), limitations: shortText(2000),
    maxTemperatureC: z.number(), outdoor: z.boolean(), finishes: z.array(shortText(100)).max(20),
  }).optional(),
  component: z.object({
    family: shortText(120), version: z.number().int().positive(), role: z.enum(['base', 'lid', 'insert']),
    compatibleRoles: z.array(z.enum(['base', 'lid', 'insert'])).max(3),
    minScale: z.number().positive(), maxScale: z.number().positive(), evidence: shortText(2000),
  }).optional(),
  rights: z.object({
    required: z.boolean(), designer: shortText(200), source: shortText(2000), license: shortText(200),
    version: shortText(120), attribution: shortText(2000), authorizationEvidence: shortText(2000), reviewed: z.boolean(),
  }).optional(),
  name: shortText(120),
  description: shortText(100_000),
  descriptionFormat: z.literal('html').optional(),
  gallery: z.array(z.object({
    type: z.enum(['image', 'video']),
    url: z.string().max(2000).refine((value) =>
      /^\/(?!\/)\S+$/.test(value) || (/^https?:\/\//i.test(value) && URL.canParse(value) && !/\s/.test(value)),
    t('mediaUrl')),
    alt: z.string().max(500),
  })).max(50).optional(),
  category: shortText(80),
  material: shortText(80),
  model: z.object({
    widthMm: z.number(),
    depthMm: z.number(),
    heightMm: z.number(),
    volumeCm3: z.number(),
  }),
  basePrice: z.number(),
  fixedFee: z.number(),
  productionDays: z.number(),
  // URL or a downscaled data URL from the admin's image upload.
  imageUrl: z.string().max(2_000_000),
  shape: z.enum(['vase', 'cylinder', 'box', 'sphere']),
  mesh: z
    .object({
      url: z.string().max(500),
      format: z.enum(['stl', '3mf']),
      fileName: shortText(255),
      sizeBytes: z.number().int().nonnegative(),
      triangleCount: z.number().int().nonnegative(),
      parts: z.array(meshPart).max(16),
      plates: z
        .array(z.object({
          id: z.number().int(),
          name: shortText(120),
          objectCount: z.number().int().nonnegative(),
          parts: z.array(meshPart).max(16),
          decorationLayout: decorationLayout.optional(),
          engravingRegion: engravingRegion.optional(),
          model: z.object({
            widthMm: z.number().positive(), depthMm: z.number().positive(), heightMm: z.number().positive(),
            volumeCm3: z.number().nonnegative(),
          }).optional(),
        }))
        .max(200),
      selectedPlates: z.array(z.number().int()).max(200),
    })
    .nullable(),
  published: z.boolean(),
  colors: z.array(z.object({ id, name: shortText(80), hex: z.string().max(20), priceDelta: z.number() })).max(50),
  engraving: z.object({
    enabled: z.boolean(),
    maxLength: z.number(),
    maxLines: z.number(),
    price: z.number(),
    fonts: z.array(shortText(60)).max(20),
    colorChoice: z.boolean(),
    colorPrice: z.number(),
  }),
  texture: z.object({ enabled: z.boolean(), price: z.number() }),
  decorationLayout: decorationLayout.optional(),
};

/** Body of POST/PUT /api/products. The id and timestamps are managed by the server. */
export const productInput = z.object(productFields);
export type ProductInput = z.infer<typeof productInput>;

// Compile-time guard: the schema must describe exactly the editable part of `Product`.
type Editable = Omit<Product, 'id' | 'createdAt' | 'updatedAt'>;
const _schemaMatchesProduct: [ProductInput, Editable] extends [Editable, ProductInput] ? true : never = true;
void _schemaMatchesProduct;

const surfaceCustomization = z.object({
  colorId: z.string().max(120),
  partColors: z.record(z.string().max(200), z.string().max(120)),
  engravingText: z.string().max(500),
  engravingFont: z.string().max(60),
  engravingColorId: z.string().max(120).nullable(),
  // The browser downscales uploads to ~512 px JPEGs; anything else is rejected.
  textureDataUrl: z
    .string()
    .max(3_000_000)
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, t('textureUrl'))
    .nullable(),
});

export const customization = surfaceCustomization.extend({
  template: z.object({ version: z.number().int().positive(), compartments: z.number().int().min(1).max(20) }).optional(),
  fitWith: z.object({
    productId: id, revision: z.number().int().positive(),
    dimensions: z.object({ widthMm: z.number().positive(), depthMm: z.number().positive(), heightMm: z.number().positive() }),
  }).optional(),
  dimensions: z.object({ widthMm: z.number(), depthMm: z.number(), heightMm: z.number() }),
  plates: z.record(z.string().regex(/^-?\d+$/), surfaceCustomization).refine(
    (plates) => Object.keys(plates).length <= 200, t('plateLimit'),
  ),
}) satisfies z.ZodType<Customization>;

const required = (message: string, max: number) => z.string().trim().min(1, message).max(max);

export const orderInput = z.object({
  customer: z.object({
    name: required(t('nameRequired'), 120),
    email: z.email(t('email')).max(200),
    phone: z.string().trim().regex(/^\+?[0-9 ()-]{5,40}$/u, t('phone'))
      .refine((value) => value.replace(/\D/g, '').length >= 5, t('phone')).optional(),
    address: z.object({
      line1: required(t('addressRequired'), 200),
      line2: z.string().trim().max(200).optional(),
      city: required(t('cityRequired'), 100),
      postalCode: required(t('postalRequired'), 20),
      country: required(t('countryRequired'), 100),
    }),
  }),
  items: z
    .array(z.object({ productId: id, customization, quantity: z.number().int().min(1).max(MAX_QUANTITY), batchId: id.optional() }))
    .min(1, t('emptyOrder'))
    .max(50),
  customerNote: z.string().trim().max(1000).optional(),
  pricingDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  checkoutKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
}) satisfies z.ZodType<OrderInput>;

/** Body of PATCH /api/orders/:id — what an admin may change after an order is placed. */
export const orderUpdate = z
  .object({
    revision: z.number().int().nonnegative().optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    status: z.enum(ORDER_STATUSES).optional(), adminNote: z.string().max(5000).optional(),
    trackingUrl: z.string().trim().max(2000).refine((value) => value === '' || isTrackingUrl(value), t('trackingUrl')).optional(),
    correction: z.boolean().optional(),
    note: z.string().trim().max(5000).optional(),
    reason: z.string().trim().max(5000).optional(),
  })
  .refine((value) => value.revision !== undefined || value.expectedRevision !== undefined, 'The current order revision is required.')
  .refine((value) => value.revision === undefined || value.expectedRevision === undefined || value.revision === value.expectedRevision, 'Conflicting order revisions.')
  .refine((value) => value.status !== undefined || value.adminNote !== undefined || value.trackingUrl !== undefined, t('emptyUpdate'))
  .transform(({ revision, expectedRevision, correction, note, reason, ...changes }) => ({
    ...changes, revision: revision ?? expectedRevision ?? 0, correction: correction ?? false,
    ...((note ?? reason) !== undefined && { note: note ?? reason }),
  }));
