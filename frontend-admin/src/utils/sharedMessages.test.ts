import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each(['en', 'pl'] as const)('shared messages in %s', (language) => {
  it('preserves administrator translations and number formatting', async () => {
    vi.stubEnv('VITE_APP_LANGUAGE', language);
    vi.resetModules();
    const messages = await import('./sharedMessages');
    const { formatNumber, t } = await import('../i18n');

    expect(messages.dimensionMinimum('Width', 5)).toBe(t("{0} must be at least {1} mm.", 'Width', 5));
    expect(messages.fixedFeeLabel('$2', '$3')).toBe(t("{0} fixed fee + {1}", '$2', '$3'));
    expect(messages.modelVolumeError(12.5, 10.25)).toBe(t("Model volume ({0} cm³) can't exceed its bounding box ({1} cm³). Check that it's in cm³, not mm³.", formatNumber(12.5, { maximumFractionDigits: 20, useGrouping: false }), formatNumber(10.25, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })));
    expect(messages.layoutPositionError('Text', 'centerX')).toBe(t("{0} {1} position must be between 0 and 100%.", 'Text', t('horizontal')));
    expect(messages.engravingTextLabel(true, 3)).toBe(`${t("Text (optional")}${t(", up to {0} lines", 3)})`);
    expect(messages.objectCountLabel(3)).toBe((await import('../i18n')).formatCount('object', 3));
    const mesh = await import('./meshMessages');
    expect(mesh.meshColorName('ABCDEF')).toBe('Color ABCDEF');
    expect(mesh.plateName(2)).toBe('Plate 2');
  });
});
