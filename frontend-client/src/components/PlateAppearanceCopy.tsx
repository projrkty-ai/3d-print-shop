import { useState } from 'react';
import type { Customization, Product } from '../types';
import { copyPlateAppearance, type AppearanceCopyField } from '../utils/customization';
import { includedProductPlates } from '../utils/meshPlates';
import { t } from '../i18n';

export function PlateAppearanceCopy({ product, value, onApply }: {
  product: Product; value: Customization; onApply: (value: Customization) => void;
}) {
  const plates = includedProductPlates(product);
  const [source, setSource] = useState(plates[0]?.id ?? 0);
  const [targets, setTargets] = useState<number[]>([]);
  const [fields, setFields] = useState<AppearanceCopyField[]>(['lettering']);
  if (plates.length < 2) return null;
  const result = copyPlateAppearance(product, value, source, targets, fields);
  return <fieldset className="option-group">
    <legend>{t("Apply selected fields to other plates")}</legend>
    <label>{t("Source plate")} <select value={source} onChange={(event) => {
      const id = Number(event.target.value); setSource(id); setTargets((previous) => previous.filter((target) => target !== id));
    }}>{plates.map((plate) => <option key={plate.id} value={plate.id}>{plate.name}</option>)}</select></label>
    <p>{t("Target plates")}</p>
    {plates.filter((plate) => plate.id !== source).map((plate) => <label key={plate.id}>
      <input type="checkbox" checked={targets.includes(plate.id)} onChange={(event) => setTargets((previous) =>
        event.target.checked ? [...previous, plate.id] : previous.filter((id) => id !== plate.id))} /> {plate.name}
    </label>)}
    <p>{t("Fields to copy")}</p>
    {(['filament', 'lettering', 'texture'] as const).map((field) => <label key={field}>
      <input type="checkbox" checked={fields.includes(field)} onChange={(event) => setFields((previous) =>
        event.target.checked ? [...previous, field] : previous.filter((item) => item !== field))} /> {t(field)}
    </label>)}
    {result.incompatible.length > 0 && <div role="status">
      <p>{t("These unsupported part keys will not be copied:")}</p>
      <ul>{result.incompatible.map(({ plateId, partKey }) => <li key={`${plateId}:${partKey}`}>
        {plates.find((plate) => plate.id === plateId)?.name}: {partKey}
      </li>)}</ul>
    </div>}
    <button type="button" className="btn btn--ghost" disabled={!targets.length || !fields.length} onClick={() => onApply(result.customization)}>
      {t("Apply selected fields")}
    </button>
  </fieldset>;
}
