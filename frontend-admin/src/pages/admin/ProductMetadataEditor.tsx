import type { ComponentInterface, EngravingRegion, Product } from '../../types';
import { t, type Message } from '../../i18n';

const regionDefaults: EngravingRegion = { widthMm: 50, heightMm: 20, minLetterMm: 2, evidence: '', blocking: false };
const roles: ComponentInterface['role'][] = ['base', 'lid', 'insert'];

function TextField({ label, value, onChange, multiline = false }: {
  label: Message; value: string; onChange: (value: string) => void; multiline?: boolean;
}) {
  return <label className="field"><span>{t(label)}</span>{multiline
    ? <textarea value={value} onChange={(event) => onChange(event.target.value)} />
    : <input value={value} onChange={(event) => onChange(event.target.value)} />}</label>;
}

function NumericField({ label, value, onChange, min, step = 'any' }: {
  label: Message; value: number; onChange: (value: number) => void; min?: number; step?: string;
}) {
  return <label className="field"><span>{t(label)}</span><input type="number" value={Number.isFinite(value) ? value : ''}
    min={min} step={step} onChange={(event) => onChange(event.target.valueAsNumber)} /></label>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="checkbox-row"><input type="checkbox" checked={checked}
    onChange={(event) => onChange(event.target.checked)} />{label}</label>;
}

function RegionEditor({ value, onChange }: { value: EngravingRegion; onChange: (value: EngravingRegion) => void }) {
  return <div className="form-grid">
    <NumericField label="Engravable width (mm)" value={value.widthMm} min={0.1} onChange={(widthMm) => onChange({ ...value, widthMm })} />
    <NumericField label="Engravable height (mm)" value={value.heightMm} min={0.1} onChange={(heightMm) => onChange({ ...value, heightMm })} />
    <NumericField label="Minimum lettering size (mm)" value={value.minLetterMm} min={0.1} onChange={(minLetterMm) => onChange({ ...value, minLetterMm })} />
    <TextField label="Measurement evidence" value={value.evidence} onChange={(evidence) => onChange({ ...value, evidence })} />
    <Toggle label={t('Enforce shop-validated engraving limits')} checked={value.blocking} onChange={(blocking) => onChange({ ...value, blocking })} />
  </div>;
}

export function ProductMetadataEditor({ product, onChange }: { product: Product; onChange: (product: Product) => void }) {
  const set = <K extends keyof Product>(key: K, value: Product[K]) => onChange({ ...product, [key]: value });
  const { template, materialProfile, component, rights } = product;
  return <>
    <section className="card">
      <h2>{t('Physical engraving guidance')}</h2>
      <p className="muted">{t('Measurements refer to the original model size. Preview guidance is not manufacturing approval.')}</p>
      <Toggle label={t('Define product engraving region')} checked={!!product.engravingRegion}
        onChange={(enabled) => set('engravingRegion', enabled ? { ...regionDefaults } : undefined)} />
      {product.engravingRegion && <RegionEditor value={product.engravingRegion} onChange={(value) => set('engravingRegion', value)} />}
      {product.mesh?.plates.map((plate) => <fieldset key={plate.id}>
        <legend>{plate.name}</legend>
        <Toggle label={t('Override engraving region for plate {0}', plate.id)} checked={!!plate.engravingRegion}
          onChange={(enabled) => set('mesh', { ...product.mesh!, plates: product.mesh!.plates.map((item) => item.id === plate.id
            ? { ...item, engravingRegion: enabled ? { ...(product.engravingRegion ?? regionDefaults) } : undefined } : item) })} />
        {plate.engravingRegion && <RegionEditor value={plate.engravingRegion} onChange={(engravingRegion) => set('mesh', {
          ...product.mesh!, plates: product.mesh!.plates.map((item) => item.id === plate.id ? { ...item, engravingRegion } : item),
        })} />}
      </fieldset>)}
    </section>
    <section className="card">
      <h2>{t('Shop-owned parametric template')}</h2>
      <p className="muted">{t('Organizer geometry and supported parameters are validated by the server, not by a browser mesh.')}</p>
      {product.mesh && <p className="field__help">{t('Remove the uploaded model before enabling an organizer template.')}</p>}
      <Toggle label={t('Enable organizer template')} checked={!!template} onChange={(enabled) => set('template', enabled
        ? { kind: 'organizer', version: 1, minCompartments: 1, maxCompartments: 8, wallMm: 2 } : undefined)} />
      {template && <div className="form-grid">
        <NumericField label="Template version" value={template.version} min={1} step="1" onChange={(version) => set('template', { ...template, version })} />
        <NumericField label="Minimum compartments" value={template.minCompartments} min={1} step="1" onChange={(minCompartments) => set('template', { ...template, minCompartments })} />
        <NumericField label="Maximum compartments" value={template.maxCompartments} min={1} step="1" onChange={(maxCompartments) => set('template', { ...template, maxCompartments })} />
        <NumericField label="Wall thickness (mm)" value={template.wallMm} min={0.1} onChange={(wallMm) => set('template', { ...template, wallMm })} />
      </div>}
    </section>
    <section className="card">
      <h2>{t('Reviewed material suitability')}</h2>
      <p className="muted">{t('Record evidence and limitations. Unknown medical, food-contact or load-bearing requirements need workshop review, not a guarantee.')}</p>
      <Toggle label={t('Define material profile')} checked={!!materialProfile} onChange={(enabled) => set('materialProfile', enabled
        ? { name: product.material, reviewedAt: '', evidence: '', limitations: '', maxTemperatureC: 50, outdoor: false, finishes: [] } : undefined)} />
      {materialProfile && <div className="form-grid">
        <TextField label="Profile name" value={materialProfile.name} onChange={(name) => set('materialProfile', { ...materialProfile, name })} />
        <TextField label="Reviewed at (ISO date)" value={materialProfile.reviewedAt} onChange={(reviewedAt) => set('materialProfile', { ...materialProfile, reviewedAt })} />
        <TextField label="Material evidence" multiline value={materialProfile.evidence} onChange={(evidence) => set('materialProfile', { ...materialProfile, evidence })} />
        <TextField label="Material limitations" multiline value={materialProfile.limitations} onChange={(limitations) => set('materialProfile', { ...materialProfile, limitations })} />
        <NumericField label="Maximum temperature (°C)" value={materialProfile.maxTemperatureC} onChange={(maxTemperatureC) => set('materialProfile', { ...materialProfile, maxTemperatureC })} />
        <Toggle label={t('Reviewed for outdoor use')} checked={materialProfile.outdoor} onChange={(outdoor) => set('materialProfile', { ...materialProfile, outdoor })} />
        <TextField label="Finishes (one per line)" multiline value={materialProfile.finishes.join('\n')}
          onChange={(value) => set('materialProfile', { ...materialProfile, finishes: value.split('\n') })} />
      </div>}
    </section>
    <section className="card">
      <h2>{t('Component compatibility')}</h2>
      <p className="muted">{t('A replacement component needs its own model and price. Matching dimensions alone do not guarantee real-world fit.')}</p>
      <Toggle label={t('Define separately purchasable component')} checked={!!component} onChange={(enabled) => set('component', enabled
        ? { family: '', version: 1, role: 'base', compatibleRoles: ['lid', 'insert'], minScale: 1, maxScale: 1, evidence: '' } : undefined)} />
      {component && <div className="form-grid">
        <TextField label="Component family" value={component.family} onChange={(family) => set('component', { ...component, family })} />
        <NumericField label="Interface version" value={component.version} min={1} step="1" onChange={(version) => set('component', { ...component, version })} />
        <label className="field"><span>{t('Component role')}</span><select value={component.role}
          onChange={(event) => set('component', { ...component, role: event.target.value as ComponentInterface['role'] })}>
          {roles.map((role) => <option key={role} value={role}>{t(role === 'base' ? 'Base component' : role === 'lid' ? 'Lid component' : 'Insert component')}</option>)}
        </select></label>
        <fieldset><legend>{t('Compatible roles')}</legend>{roles.map((role) => <Toggle key={role}
          label={t(role === 'base' ? 'Base component' : role === 'lid' ? 'Lid component' : 'Insert component')}
          checked={component.compatibleRoles.includes(role)}
          onChange={(checked) => set('component', { ...component, compatibleRoles: checked
            ? [...component.compatibleRoles, role] : component.compatibleRoles.filter((item) => item !== role) })} />)}</fieldset>
        <NumericField label="Minimum fit scale" value={component.minScale} min={0.01} onChange={(minScale) => set('component', { ...component, minScale })} />
        <NumericField label="Maximum fit scale" value={component.maxScale} min={0.01} onChange={(maxScale) => set('component', { ...component, maxScale })} />
        <TextField label="Fit validation evidence" multiline value={component.evidence} onChange={(evidence) => set('component', { ...component, evidence })} />
      </div>}
    </section>
    <section className="card">
      <h2>{t('Design attribution and commercial rights')}</h2>
      <p className="muted">{t('Rights review is an administrator attestation, not automatic license verification. Saved manufacturing records retain their original rights.')}</p>
      <Toggle label={t('Attach rights record')} checked={!!rights} onChange={(enabled) => set('rights', enabled
        ? { required: true, designer: '', source: '', license: '', version: '', attribution: '', authorizationEvidence: '', reviewed: false } : undefined)} />
      {rights && <div className="form-grid">
        <Toggle label={t('Require rights review before publication')} checked={rights.required} onChange={(required) => set('rights', { ...rights, required })} />
        <TextField label="Designer" value={rights.designer} onChange={(designer) => set('rights', { ...rights, designer, reviewed: false })} />
        <TextField label="Design source URL" value={rights.source} onChange={(source) => set('rights', { ...rights, source, reviewed: false })} />
        <TextField label="License identifier" value={rights.license} onChange={(license) => set('rights', { ...rights, license, reviewed: false })} />
        <TextField label="License version" value={rights.version} onChange={(version) => set('rights', { ...rights, version, reviewed: false })} />
        <TextField label="Public attribution" multiline value={rights.attribution} onChange={(attribution) => set('rights', { ...rights, attribution, reviewed: false })} />
        <TextField label="Commercial authorization evidence" multiline value={rights.authorizationEvidence} onChange={(authorizationEvidence) => set('rights', { ...rights, authorizationEvidence, reviewed: false })} />
        <Toggle label={t('I have reviewed commercial authorization')} checked={rights.reviewed} onChange={(reviewed) => set('rights', { ...rights, reviewed })} />
      </div>}
    </section>
  </>;
}
