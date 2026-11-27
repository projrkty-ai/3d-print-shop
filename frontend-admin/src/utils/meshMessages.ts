import { t } from '../i18n';

export const noTriangles = (label: string) => t("No triangles found — is this a valid {0} file?", label);
export const invalidCoordinates = (label: string) => t("The {0} file contains invalid coordinates.", label);
export const unsupportedUnit = (unit: string) => t("Unsupported 3MF unit \"{0}\".", unit);
export const meshColorName = (hex: string) => `Color ${hex}`;
export const meshMaterialName = (hex: string) => `Material ${hex}`;
export const uncoloredName = () => 'Uncolored';
export const invalidPlate = (id: number) => t("Plate {0} is not printable or does not exist in the project.", id);
export const invalidProjectXml = (path: string) => t("The project's {0} is not valid XML.", path);
export const invalidTransform = (value: string) => t("Invalid 3MF transform \"{0}\".", value);
export const plateName = (id: number) => `Plate ${id}`;
export const missingProjectFile = (path: string) => t("The project refers to {0}, which is missing from the file.", path);
export const missingFilamentColor = (filament: number) => t("The project has no color for filament {0}.", filament);
export const filamentName = (filament: number) => `Filament ${filament}`;
export const missingProjectObject = (id: string, path: string) => t("The project refers to object {0} in {1}, which doesn't exist.", id, path);
