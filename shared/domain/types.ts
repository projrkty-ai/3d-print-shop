import type { ComponentInterface, ComponentSelection, DesignRights, EngravingRegion, MaterialProfile, ParametricTemplate, TemplateSelection } from './advanced';
import type { GuestOrderWorkflow, ManufacturingSnapshot, OrderWorkflow } from './orderWorkflow';
export type * from './advanced';
export * from './orderWorkflow';

/** Geometry used by the live 3D preview on the product page. */
export type PreviewShape = 'vase' | 'cylinder' | 'box' | 'sphere';

/** Print size along each axis, in millimeters. */
export interface Dimensions {
  widthMm: number;
  depthMm: number;
  heightMm: number;
}

export type MeshFormat = 'stl' | '3mf';

/** Percent coordinates on the unwrapped surface: X runs around it, Y runs bottom to top. */
export interface SurfacePoint {
  centerX: number;
  centerY: number;
}

export interface TextLayout extends SurfacePoint {
  horizontalAlign: 'left' | 'center' | 'right';
  verticalAlign: 'top' | 'middle' | 'bottom';
}

export interface TextureLayout extends SurfacePoint {
  width: number;
  height: number;
}

export interface DecorationLayout {
  text?: TextLayout;
  /** Omitted preserves the legacy, repeating texture; defined places one image at this size. */
  texture?: TextureLayout;
}

/** A differently colored part of a multi-color model file (one per color in the file). */
export interface MeshPart {
  /** Stable identity derived from the file (material/color), used to match triangles to parts. */
  key: string;
  /** Name shown to customers; starts as the material name from the file and can be edited. */
  name: string;
  /** The color the designer gave this part in the file (#rrggbb). */
  fileColor: string;
}

/** A build plate of a slicer project (Bambu Studio / OrcaSlicer 3MF). */
export interface MeshPlate {
  id: number;
  name: string;
  /** Printable object instances on the plate. */
  objectCount: number;
  /** Original dimensions and solid volume of this plate, when analyzed by the editor. */
  model?: ModelSpec;
  /** Color regions used on this plate; empty for a single-color plate. */
  parts: MeshPart[];
  decorationLayout?: DecorationLayout;
  engravingRegion?: EngravingRegion;
}

/** A 3D model file (STL or 3MF) shown in the preview instead of the generic shape. */
export interface MeshFile {
  /** Where the file lives: a site path (bundled demos, `/api/model-files/<id>` uploads) or an https:// URL. */
  url: string;
  format: MeshFormat;
  fileName: string;
  sizeBytes: number;
  triangleCount: number;
  /** Color parts from the file; empty for single-color models (customers then pick one color). */
  parts: MeshPart[];
  /** Plates of a multi-plate slicer project; empty for other files. */
  plates: MeshPlate[];
  /** Plates sold together; empty when the file has no plates. */
  selectedPlates: number[];
}

/** The original (unscaled) model that prices are derived from. */
export interface ModelSpec extends Dimensions {
  /** Material volume of the model at original size, in cm³ (from the slicer). */
  volumeCm3: number;
}

export interface ColorOption {
  id: string;
  name: string;
  hex: string;
  priceDelta: number;
}

export interface EngravingLimits {
  /** Total characters allowed, not counting line breaks. */
  maxLength: number;
  /** Lines of text allowed; 1 means a single-line engraving. */
  maxLines: number;
}

export interface EngravingConfig extends EngravingLimits {
  enabled: boolean;
  price: number;
  fonts: string[];
  /** Customers may fill the letters with one of the product's filament colors. */
  colorChoice: boolean;
  /** Added when the letters get their own color (on top of any premium filament surcharge). */
  colorPrice: number;
}

export interface TextureConfig {
  enabled: boolean;
  price: number;
}

export interface ProductMedia {
  type: 'image' | 'video';
  url: string;
  alt: string;
}

export interface Product {
  id: string;
  /** Legacy records begin at revision 1. */
  revision?: number;
  engravingRegion?: EngravingRegion;
  template?: ParametricTemplate;
  materialProfile?: MaterialProfile;
  component?: ComponentInterface;
  rights?: DesignRights;
  name: string;
  description: string;
  /** Absent on legacy products, whose descriptions are plain text. */
  descriptionFormat?: 'html';
  /** Additional media shown only in the product carousel. */
  gallery?: ProductMedia[];
  category: string;
  material: string;
  model: ModelSpec;
  /** Price of a print at the model's original size; scaled prints are priced by volume. */
  basePrice: number;
  /**
   * Charged on every print regardless of size (setup, machine time, handling).
   * The rest of `basePrice` is charged per cm³ of material.
   */
  fixedFee: number;
  productionDays: number;
  /** Optional photo (URL or data URL) shown in the catalog. */
  imageUrl: string;
  /** Generic preview geometry, used when there is no model file (and for catalog icons). */
  shape: PreviewShape;
  mesh: MeshFile | null;
  published: boolean;
  colors: ColorOption[];
  engraving: EngravingConfig;
  texture: TextureConfig;
  /** Placement for products without build plates; plates keep their own layouts. */
  decorationLayout?: DecorationLayout;
  createdAt: string;
  updatedAt: string;
}

/** Choices a customer makes on the product page. */
export interface SurfaceCustomization {
  /** Filament color for single-color models. */
  colorId: string;
  /** For multi-color models: part key → filament color id. Parts not listed keep their file color. */
  partColors: Record<string, string>;
  engravingText: string;
  engravingFont: string;
  /** Filament color for the engraved letters; null leaves them in the print color. */
  engravingColorId: string | null;
  /** Downscaled image (data URL) applied as a relief texture. */
  textureDataUrl: string | null;
}

/** One scale for the set, with independent appearances for its included plates. */
export interface Customization extends SurfaceCustomization {
  template?: TemplateSelection;
  /** An explicit fit check against another separately priced catalog component. */
  fitWith?: ComponentSelection;
  dimensions: Dimensions;
  /** Plate id → appearance; empty for products without plates. */
  plates: Record<string, SurfaceCustomization>;
}

export interface AppearanceSummary {
  colorName: string;
  colorHex: string;
  engravingColor?: { name: string; hex: string };
  parts?: { name: string; colorName: string; colorHex: string }[];
  decorationLayout?: DecorationLayout;
}

export interface CartItem {
  id: string;
  batchId?: string;
  productId: string;
  productName: string;
  customization: Customization;
  /** Snapshot of labels so the cart stays readable if the admin edits the product. */
  sizeLabel: string;
  colorName: string;
  colorHex: string;
  /** Text color of the engraving, if the customer chose one. */
  engravingColor?: { name: string; hex: string };
  /** Admin-defined placement snapshot for fulfillment. */
  decorationLayout?: DecorationLayout;
  /** Per-part colors of a multi-color model, as chosen when added to the cart. */
  parts?: { name: string; colorName: string; colorHex: string }[];
  /** Snapshot of every plate included in this set. */
  plates?: { id: number; name: string; objectCount: number; appearance?: AppearanceSummary }[];
  unitPrice: number;
  quantity: number;
  addedAt: string;
}

/** One line of a price breakdown, e.g. the print itself or an engraving surcharge. */
export interface PriceLine {
  label: string;
  amount: number;
  /** Optional explanation shown under the label, e.g. how the amount was derived. */
  note?: string;
}

export const ORDER_STATUSES = ['pending', 'paid', 'printing', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  postalCode: string;
  country: string;
}

export interface Customer {
  name: string;
  email: string;
  phone?: string;
  address: Address;
}

/** A configured product as ordered: the customer's choices plus a readable, priced snapshot. */
export type OrderItem = Omit<CartItem, 'id' | 'addedAt'> & {
  manufacturing?: ManufacturingSnapshot;
  priceLines: PriceLine[];
  lineTotal: number;
};

/** Online payment is not available yet; offline payment is not tracked by the system. */
export interface PaymentPlaceholder {
  status: 'not_tracked';
  provider: null;
  amountMinor: number;
  currency: string;
  createdAt: string;
}

export interface Order {
  workflow?: OrderWorkflow;
  id: string;
  /** Human-friendly reference shown to customers, e.g. PF-261018-K7QX. */
  number: string;
  status: OrderStatus;
  customer: Customer;
  items: OrderItem[];
  total: number;
  currency: string;
  /** Absent on orders created before payment tracking was introduced. */
  payment?: PaymentPlaceholder;
  customerNote?: string;
  adminNote: string;
  /** Optional carrier tracking link; an empty value clears it. */
  trackingUrl?: string;
  createdAt: string;
  updatedAt: string;
}

/** An order as listed with `view=summary`: no configurations, textures or workflow records. */
export interface OrderSummary extends Omit<Order, 'items' | 'workflow'> {
  items: Omit<OrderItem, 'customization' | 'manufacturing'>[];
}

export interface PlacedOrder extends Order {
  /** Shown once at checkout; required for guest tracking. */
  trackingToken: string;
  /** This checkout key had already placed this order, from details that differ from the ones just sent. */
  changesIgnored?: true;
}

export interface TrackedOrder {
  workflow?: GuestOrderWorkflow;
  number: string;
  status: OrderStatus;
  createdAt: string;
  total: number;
  currency: string;
  trackingUrl?: string;
  items: { productName: string; quantity: number; lineTotal: number }[];
}

export interface OrderReport {
  orderCount: number;
  cancelledCount: number;
  totals: { currency: string; amount: number }[];
  daily: { date: string; count: number }[];
  products: { productId: string; productName: string; quantity: number }[];
}

export interface ProductReview {
  id: string;
  productId: string;
  author: string;
  rating: number;
  text: string;
  createdAt: string;
}

export interface ProductRating {
  productId: string;
  count: number;
  average: number;
}

export interface MediaLibrary {
  items: { id: string; url: string; sizeBytes: number; uploadedAt: string; inUse: boolean }[];
  unusedCount: number;
}

export interface ModeratedReview extends ProductReview {
  status: 'pending' | 'approved' | 'rejected';
}

/** What the checkout sends; prices are always computed on the server. */
export interface OrderInput {
  customer: Customer;
  items: { productId: string; customization: Customization; quantity: number; batchId?: string }[];
  customerNote?: string;
  pricingDigest?: string;
  /** Random secret (32 bytes, base64url) repeated on every retry, so one checkout places at most one order. */
  checkoutKey?: string;
}

export interface PricingPreview {
  digest: string;
  items: OrderItem[];
  total: number;
  currency: string;
}

export interface SharedConfiguration {
  productId: string;
  customization: Customization;
  quantity: number;
}
