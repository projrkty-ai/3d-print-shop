import type { OrderItem, OrderStatus, Product } from './types';

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['paid', 'cancelled'], paid: ['printing', 'cancelled'],
  printing: ['shipped', 'cancelled'], shipped: ['delivered'], delivered: [], cancelled: [],
};
export interface ManufacturingAsset {
  id: string; name: string; sha256: string; sizeBytes: number; sourceUrl?: string;
}
export interface ManufacturingSnapshot {
  productRevision: number; specificationSha256: string;
  material: string; materialProfile?: Product['materialProfile'];
  model: Product['model'] & { shape: Product['shape'] }; template?: Product['template']; mesh?: Product['mesh'];
  rights?: Product['rights']; component?: Product['component']; engravingRegion?: Product['engravingRegion'];
  fitReference?: { productId: string; productRevision: number; model: Product['model']; component?: Product['component'] };
  assets: ManufacturingAsset[];
  manualDecoration: boolean;
  geometryAtOrderedDimensions?: boolean;
  preparedVolumeCm3?: number;
}
export interface StatusEvent {
  at: string; from: OrderStatus; to: OrderStatus; note?: string; correction: boolean;
}
export interface OrderProof {
  version: number; createdAt: string; description: string; image?: string;
  imageAssetId?: string;
  decision?: { version: number; at: string; outcome: 'approved' | 'correction'; comment?: string };
}
export interface Inspection {
  id: string; at: string; line: number; unit: number; checks: { label: string; passed: boolean }[];
  outcome: 'pass' | 'fail'; evidence?: string;
}
export interface DefectCase {
  id: string; at: string; line: number; unit: number; comment: string; evidence?: string;
  evidenceAssetId?: string;
}
export interface RemakeJob {
  id: string; at: string; defectId?: string; inspectionId?: string; reason: string;
  specification: 'original' | 'approved-correction'; proofVersion?: number;
  proof?: OrderProof;
  /** Without texture images; those stay on the ordered item and are included in the remake package. */
  items: OrderItem[]; status: 'pending' | 'printing' | 'passed' | 'failed' | 'fulfilled';
  history: { at: string; status: RemakeJob['status']; note: string }[];
}
export interface GuestOrderWorkflow {
  revision: number; proofRequired: boolean; proof?: OrderProof;
  defectWindowDays: number; deliveredAt?: string; defectDeadline?: string;
  defects: Omit<DefectCase, 'evidence' | 'evidenceAssetId'>[];
}
export interface OrderWorkflow {
  revision: number; historyAvailable: boolean; history: StatusEvent[];
  proofRequired: boolean; proofs: OrderProof[];
  productionProofVersion?: number;
  inspectionRequired: boolean; checklist: string[]; inspections: Inspection[];
  defectWindowDays: number; deliveredAt?: string;
  defects: DefectCase[]; remakes: RemakeJob[];
}
export interface ManufacturingPackage {
  format: 'printforge-manufacturing-v1'; orderId: string; revision: number;
  items: OrderItem[];
  remakeId?: string; proof?: OrderProof;
  assets: (ManufacturingAsset & { base64: string })[];
  instructions: string;
}

/** What an administrator submits to POST /orders/:id/workflow; the sender adds the order revision. */
export type WorkflowActionInput =
  | { action: 'policy'; proofRequired: boolean; inspectionRequired: boolean; checklist: string[]; defectWindowDays: number }
  | { action: 'proof'; description: string; image?: string }
  | { action: 'inspection'; line: number; unit: number; checks: Inspection['checks']; outcome: Inspection['outcome']; evidence?: string }
  | { action: 'remake'; defectId?: string; inspectionId?: string; reason: string;
    specification: RemakeJob['specification']; proofVersion?: number }
  | { action: 'remake-status'; id: string; status: Exclude<RemakeJob['status'], 'pending'>; note: string };

/** What a guest with a tracking code submits to POST /orders/track/workflow; the sender adds the revision. */
export type GuestActionInput =
  | { action: 'proof'; version: number; outcome: NonNullable<OrderProof['decision']>['outcome']; comment?: string }
  | { action: 'defect'; line: number; unit: number; comment: string; evidence?: string };
