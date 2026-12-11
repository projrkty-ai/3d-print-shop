import type { Dimensions } from './types';

export interface EngravingRegion {
  widthMm: number;
  heightMm: number;
  minLetterMm: number;
  /** Evidence identifier for the workshop's validated measurements. */
  evidence: string;
  blocking: boolean;
}

export interface ParametricTemplate {
  kind: 'organizer';
  version: number;
  minCompartments: number;
  maxCompartments: number;
  wallMm: number;
}

export interface MaterialProfile {
  name: string;
  reviewedAt: string;
  evidence: string;
  limitations: string;
  maxTemperatureC: number;
  outdoor: boolean;
  finishes: string[];
}

export interface ComponentInterface {
  family: string;
  version: number;
  role: 'base' | 'lid' | 'insert';
  compatibleRoles: ('base' | 'lid' | 'insert')[];
  minScale: number;
  maxScale: number;
  evidence: string;
}

export interface DesignRights {
  required: boolean;
  designer: string;
  source: string;
  license: string;
  version: string;
  attribution: string;
  authorizationEvidence: string;
  reviewed: boolean;
}

export interface TemplateSelection {
  version: number;
  compartments: number;
}

export interface ComponentSelection {
  productId: string;
  revision: number;
  dimensions: Dimensions;
}
