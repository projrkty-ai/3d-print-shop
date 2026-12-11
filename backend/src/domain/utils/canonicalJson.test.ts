import { describe, expect, it } from 'vitest';
import { canonicalJson, compareCodeUnits } from '../../../../shared/domain/utils/canonicalJson';

describe('canonical JSON', () => {
  it('ignores insertion order and undefined entries at every depth', () => {
    const first = { b: 1, a: { d: [1, { z: null, y: 'text' }], c: undefined }, e: undefined };
    const second = { a: { d: [1, { y: 'text', z: null }] }, b: 1 };
    expect(canonicalJson(first)).toBe(canonicalJson(second));
    expect(canonicalJson(first)).toBe('{"a":{"d":[1,{"y":"text","z":null}]},"b":1}');
    expect(canonicalJson([undefined, 1])).toBe('[null,1]');
  });

  it('orders keys by code unit so the result does not depend on the runtime locale', () => {
    // Locale collation would interleave case and place the accented key before "z".
    expect(canonicalJson({ a: 1, B: 2, z: 3, ä: 4, 10: 5, 2: 6 })).toBe('{"10":5,"2":6,"B":2,"a":1,"z":3,"ä":4}');
    expect(['ä', 'z', 'a', 'B'].sort(compareCodeUnits)).toEqual(['B', 'a', 'z', 'ä']);
  });

  it('keeps distinct keys distinct even when a collator treats them as equal', () => {
    const composed = '\u00e9';
    const decomposed = 'e\u0301';
    expect(composed.localeCompare(decomposed)).toBe(0);
    expect(canonicalJson({ [composed]: 1, [decomposed]: 2 })).toBe(canonicalJson({ [decomposed]: 2, [composed]: 1 }));
  });
});
