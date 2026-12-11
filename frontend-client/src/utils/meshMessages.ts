import { t } from '../i18n';

export const noTriangles = (label: string) => t("No triangles found — is this a valid {value0} file?", { value0: label });
export const invalidCoordinates = (label: string) => t("The {value0} file contains invalid coordinates.", { value0: label });
export const unsupportedUnit = (unit: string) => t("Unsupported 3MF unit \"{value0}\".", { value0: unit });
export const meshColorName = (hex: string) => t("Color {value0}", { value0: hex });
export const meshMaterialName = (hex: string) => t("Material {value0}", { value0: hex });
export const uncoloredName = () => t("Uncolored");
export const invalidPlate = (id: number) => t("Plate {value0} is not printable or does not exist in the project.", { value0: id });
export const invalidProjectXml = (path: string) => t("The project's {value0} is not valid XML.", { value0: path });
export const invalidTransform = (value: string) => t("Invalid 3MF transform \"{value0}\".", { value0: value });
export const plateName = (id: number) => t("Plate {value0}", { value0: id });
export const missingProjectFile = (path: string) => t("The project refers to {value0}, which is missing from the file.", { value0: path });
export const missingFilamentColor = (filament: number) => t("The project has no color for filament {value0}.", { value0: filament });
export const filamentName = (filament: number) => t("Filament {value0}", { value0: filament });
export const missingProjectObject = (id: string, path: string) => t("The project refers to object {value0} in {value1}, which doesn't exist.", { value0: id, value1: path });
