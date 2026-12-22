import { describe, expect, it } from 'vitest';
import { type Design, getNode, hasSlot, mirrorPath, type PartNode, setNode, validateDesign } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { SIMPLE_RULES } from '../src/core/rules.ts';

const wheel: PartNode = { type: 'wheel', size: 's' };
const core = (slots: PartNode['slots']): Design => ({ root: { type: 'core', size: 'm', slots } });
const errors = (d: unknown, rules = SIMPLE_RULES) => validateDesign(d as Design, rules).join(' ');

describe('validateDesign', () => {
  it('accepts every house design under the current rules', () => {
    for (const h of HOUSE) expect(validateDesign(h.design), h.id).toEqual([]);
  });

  it('rejects a design over budget', () => {
    expect(errors(core({ fl: wheel }), { ...SIMPLE_RULES, budget: 20 })).toMatch(/budget/);
  });

  it('rejects too many motors', () => {
    expect(errors(core({ fl: wheel, fr: wheel }), { ...SIMPLE_RULES, maxMotors: 1 })).toMatch(/motors/);
  });

  it('takes any part in any slot, but not in a slot its parent lacks', () => {
    for (const slot of ['front', 'back', 'top', 'fl', 'left'] as const) for (const type of ['hammer', 'spinner', 'wheel', 'leg', 'skid'] as const) expect(errors(core({ bl: wheel, [slot]: { type, size: 's' } })), `${type} ${slot}`).toBe('');
    expect(errors(core({ fl: { ...wheel, slots: { left: wheel } } }))).toMatch(/no left slot/);
  });

  it('rejects unknown parts and sizes', () => {
    expect(errors(core({ fl: { type: 'laser', size: 's' } as never }))).toMatch(/Unknown part/);
    expect(errors(core({ fl: { type: 'wheel', size: 'xl' } as never }))).toMatch(/unknown size/);
  });

  it('rejects a robot without motors', () => {
    expect(errors(core({ front: { type: 'armour', size: 's' } }))).toMatch(/at least one motor/);
  });

  it('rejects a non-core root and a second core', () => {
    expect(errors({ root: wheel })).toMatch(/root/);
    expect(errors(core({ fl: wheel, top: { type: 'core', size: 's' } }))).toMatch(/can't go/);
  });

  it('returns errors instead of throwing on malformed JSON', () => {
    const bad = ['null', '{}', '[]', '3', '"x"', '{"root":null}', '{"root":5}', '{"root":{}}',
      '{"root":{"type":"core","size":"m","slots":{"fl":5}}}', '{"root":{"type":"core","size":"m","slots":"abc"}}',
      '{"root":{"type":"core"}}'];
    for (const json of bad) expect(validateDesign(JSON.parse(json)).length, json).toBeGreaterThan(0);
  });

  it('returns errors for part types that are Object.prototype names', () => {
    for (const type of ['toString', 'constructor', '__proto__']) {
      const d = JSON.parse(`{"root":{"type":"core","size":"m","slots":{"fl":{"type":"${type}","size":"s"}}}}`);
      expect(() => validateDesign(d), type).not.toThrow();
      expect(validateDesign(d).length, type).toBeGreaterThan(0);
    }
  });

  it('returns errors for sizes that are Object.prototype names', () => {
    expect(validateDesign(core({ fl: { type: 'wheel', size: 'constructor' as never } })).length).toBeGreaterThan(0);
  });
});

describe('setNode', () => {
  const d = core({ front: { type: 'segment', size: 's', slots: { left: wheel } } });

  it('returns an edited copy and leaves the original alone', () => {
    const before = structuredClone(d);
    const out = setNode(d, 'front.right', wheel);
    expect(getNode(out, 'front.right')).toEqual(wheel);
    expect(d).toEqual(before);
  });

  it('removes a part together with what is bolted to it', () => {
    const out = setNode(d, 'front', null);
    expect(getNode(out, 'front')).toBeUndefined();
    expect(getNode(out, 'front.left')).toBeUndefined();
    expect(getNode(d, 'front.left')).toEqual(wheel);
  });
});

describe('mirrorPath', () => {
  it('swaps left and right, including nested paths', () => {
    expect(mirrorPath('fl')).toBe('fr');
    expect(mirrorPath('br')).toBe('bl');
    expect(mirrorPath('front.left')).toBe('front.right');
    expect(mirrorPath('fl.top.right')).toBe('fr.top.left');
  });

  it('returns null on the centre line', () => {
    for (const p of ['', 'front', 'back', 'top', 'front.front.top']) expect(mirrorPath(p), p).toBeNull();
  });
});

describe('hasSlot', () => {
  it('knows which slots the part at a path has', () => {
    const d = core({ fl: { type: 'frame', size: 's', slots: { left: wheel } }, fr: wheel });
    expect(hasSlot(d, 'fl')).toBe(true);
    expect(hasSlot(d, 'fl.left')).toBe(true);
    // The mirror image of fl.left: a wheel carries nothing.
    expect(hasSlot(d, mirrorPath('fl.left')!)).toBe(false);
    expect(hasSlot(d, 'bl.left')).toBe(false);
  });
});
