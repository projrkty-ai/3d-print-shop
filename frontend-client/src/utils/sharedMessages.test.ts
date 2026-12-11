import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each(['en', 'pl'] as const)('shared messages in %s', (language) => {
  it('preserves storefront translations and number formatting', async () => {
    vi.stubEnv('VITE_APP_LANGUAGE', language);
    vi.resetModules();
    const messages = await import('./sharedMessages');
    const { t } = await import('../i18n');

    expect(messages.dimensionMinimum('Width', 5)).toBe(t("{value0} must be at least {value1} mm.", { value0: 'Width', value1: 5 }));
    expect(messages.fixedFeeLabel('$2', '$3')).toBe(t("{value0} fixed fee + {value1}", { value0: '$2', value1: '$3' }));
    expect(messages.modelVolumeError(12.5, 10.25)).toBe(t("Model volume ({value0} cm³) can't exceed its bounding box ({value1} cm³). Check that it's in cm³, not mm³.", { value0: 12.5, value1: '10.3' }));
    expect(messages.layoutPositionError('Text', 'centerX')).toBe(t("{value0} {value1} position must be between 0 and 100%.", { value0: 'Text', value1: 'horizontal' }));
    expect(messages.engravingTextLabel(true, 3)).toBe(t('Text (optional, up to {value0} lines)', { value0: 3 }));
    expect(messages.objectCountLabel(3)).toBe(t('{count} objects', { count: 3 }));
    const mesh = await import('./meshMessages');
    expect(mesh.meshColorName('ABCDEF')).toBe(t("Color {value0}", { value0: 'ABCDEF' }));
    expect(mesh.plateName(2)).toBe(t("Plate {value0}", { value0: 2 }));
  });
});
