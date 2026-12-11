import type {
  Customer, CustomerSlicingProfile, ExternalProject, FilamentChoice, MeshFormat, ProjectFile, ProjectPrintChoice, ProjectPrintSettings,
} from '../../shared/domain/types';

export * from '../../shared/domain/types';
export * from './modelSearch';
// A Print on Demand product: a project the shop reviewed and prints at a fixed price.
export type {
  ProjectPrintChoice as ReadyPrintChoice, ProjectPrintOptions as ReadyPrintOptions, ProjectQuote as ReadyQuote,
  PublicProjectProduct as ReadyProduct,
} from '../../shared/domain/types';

export type ProjectRef = Pick<ExternalProject, 'source' | 'id'>;

/** Print time and filament of one copy of a customer's model, per color part. */
export interface CustomPrintMeasurements {
  printMinutes: number;
  parts: { key: string; grams: number }[];
}

/** An uploaded file, not yet part of an order; the key proves it is this customer's upload. */
export interface CustomerUpload {
  fileId: string;
  uploadKey: string;
  fileName: string;
  format: MeshFormat;
  sizeBytes: number;
}

/** Repeated on every retry, so one checkout places at most one order (see `store/checkoutKey.ts`). */
interface Checkout {
  checkoutKey: string;
}

export interface CustomOrderInput extends Checkout {
  customer: Customer;
  files: {
    fileId: string;
    uploadKey: string;
    quantity: number;
    profile: CustomerSlicingProfile;
    /** The browser's slicing of one copy; omitted when it could not be sliced. */
    estimate?: CustomPrintMeasurements;
    /** Filament type and color per color part of the model. */
    parts: { key: string; name: string; filamentId: string; colorId: string }[];
  }[];
  customerNote?: string;
}

export interface ProjectOrderInput extends Checkout {
  customer: Customer;
  project: Omit<ExternalProject, 'description' | 'license'>;
  /** One item per chosen model; `file: null` orders the whole project when the site lists no files. */
  items: { file: Pick<ProjectFile, 'id' | 'name'> | null; settings: ProjectPrintSettings }[];
  sameSettingsForAll: boolean;
  notes: string;
}

export interface ReadyProductOrderInput extends Checkout {
  customer: Customer;
  sets: number;
  notes: string;
  /** Materials and colors per model, in the product's order; another material makes it a quote request. */
  items: { fileId: string | null; filaments: FilamentChoice[] }[];
  /** Sliced products: the chosen variants and scale. */
  print?: ProjectPrintChoice;
}
