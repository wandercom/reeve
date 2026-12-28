import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_PROTECTION_FLOORS,
  type ParsedProtectionSettings,
  parseProtectionSettings,
  protectionRank,
} from '../../src/domain/protection-level.js';
import type { ReviewClass } from '../../src/domain/review-class.js';

// Independent tests, derived from the task and rulings only.
// Authority: normative. Every expected value is a direct or derived consequence of the task text
// (the API section, the check table) and of rulings 1-5 and 9.

const LEVELS: readonly ReviewClass[] = ['routine', 'standard', 'sensitive', 'restricted'];

function refusal(reason: string, field: string): ParsedProtectionSettings {
  return { ok: false, reason, field } as ParsedProtectionSettings;
}

function withFloors(floors: unknown, enabled: unknown = true): unknown {
  return { enabled, floors };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function keyed(count: number, level: ReviewClass = 'sensitive'): Record<string, ReviewClass> {
  const floors: Record<string, ReviewClass> = {};
  for (let i = 0; i < count; i += 1) {
    floors[`act_${i}`] = level;
  }
  return floors;
}

describe('protectionRank', () => {
  it('ranks routine 0, standard 1, sensitive 2, restricted 3 (a mis-ordered or off-by-one rank turns it red)', () => {
    expect(LEVELS.map((level) => protectionRank(level))).toEqual([0, 1, 2, 3]);
  });

  it('throws TypeError for near-miss spellings: other capitalisation, padding, empty (loose matching turns it red)', () => {
    for (const bad of [
      'Routine',
      'STANDARD',
      'Sensitive',
      'rEstricted',
      'routine ',
      ' routine',
      'standard\n',
      'restricted\u0000',
      '',
      'critical',
    ]) {
      expect(() => protectionRank(bad as unknown as ReviewClass), JSON.stringify(bad)).toThrow(
        TypeError,
      );
    }
  });

  it('throws TypeError for the names every object inherits (a lookup table indexed by the value turns it red)', () => {
    for (const bad of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
      'valueOf',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
      '__defineGetter__',
    ]) {
      expect(() => protectionRank(bad as unknown as ReviewClass), bad).toThrow(TypeError);
    }
  });

  it('throws TypeError for values that are not strings, including ones that coerce to a level (loose equality turns it red)', () => {
    const coercible = {
      toString: () => 'sensitive',
      valueOf: () => 'sensitive',
    };
    for (const bad of [
      undefined,
      null,
      0,
      1,
      3,
      true,
      false,
      1n,
      Symbol('routine'),
      () => 'routine',
      {},
      [],
      ['routine'],
      ['sensitive'],
      new String('routine'),
      coercible,
      new Date(0),
    ]) {
      expect(() => protectionRank(bad as unknown as ReviewClass)).toThrow(TypeError);
    }
  });
});

describe('parseProtectionSettings: accepted values', () => {
  it('returns the task example with floors sorted by actionType and enabled as given', () => {
    const input = {
      enabled: true,
      floors: { send_quote: 'sensitive', 'reeve.tcpa/send_campaign': 'restricted' },
    };
    expect(parseProtectionSettings(input)).toStrictEqual({
      ok: true,
      settings: {
        enabled: true,
        floors: [
          { actionType: 'reeve.tcpa/send_campaign', level: 'restricted' },
          { actionType: 'send_quote', level: 'sensitive' },
        ],
      },
    });
  });

  it('keeps every one of the four levels attached to its own key (a swapped or defaulted level turns it red)', () => {
    const result = parseProtectionSettings(
      withFloors({ a_r: 'routine', b_s: 'standard', c_x: 'sensitive', d_z: 'restricted' }),
    );
    expect(result).toStrictEqual({
      ok: true,
      settings: {
        enabled: true,
        floors: [
          { actionType: 'a_r', level: 'routine' },
          { actionType: 'b_s', level: 'standard' },
          { actionType: 'c_x', level: 'sensitive' },
          { actionType: 'd_z', level: 'restricted' },
        ],
      },
    });
  });

  it('accepts empty floors, enabled or not', () => {
    expect(parseProtectionSettings(withFloors({}, true))).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [] },
    });
    expect(parseProtectionSettings(withFloors({}, false))).toStrictEqual({
      ok: true,
      settings: { enabled: false, floors: [] },
    });
  });

  it('returns the floors of disabled settings too (dropping them when enabled is false turns it red)', () => {
    expect(parseProtectionSettings(withFloors({ send_quote: 'restricted' }, false))).toStrictEqual({
      ok: true,
      settings: { enabled: false, floors: [{ actionType: 'send_quote', level: 'restricted' }] },
    });
  });

  it('still refuses bad floors when enabled is false (skipping validation of disabled settings turns it red)', () => {
    expect(parseProtectionSettings(withFloors({ Bad: 'sensitive' }, false))).toStrictEqual(
      refusal('bad-action-type', 'Bad'),
    );
    expect(parseProtectionSettings(withFloors({ ok_one: 'loud' }, false))).toStrictEqual(
      refusal('unknown-level', 'ok_one'),
    );
  });

  it('sorts floors by UTF-16 code units whatever the insertion order (locale or numeric ordering turns it red)', () => {
    // '-'(45) '.'(46) '/'(47) '0'(48) '9'(57) '_'(95) 'a'(97); and 'a10' before 'a9'.
    const names = ['a_x', 'aax', 'a9', 'a10', 'a0x', 'a/x', 'a.x', 'a-x', 'a1', 'a2'];
    const expected = [...names].sort();
    expect(expected).toEqual(['a-x', 'a.x', 'a/x', 'a0x', 'a1', 'a10', 'a2', 'a9', 'a_x', 'aax']);
    for (const order of [names, [...names].reverse()]) {
      const floors: Record<string, ReviewClass> = {};
      for (const name of order) {
        floors[name] = 'standard';
      }
      const result = parseProtectionSettings(withFloors(floors));
      expect(result.ok && result.settings.floors.map((f) => f.actionType)).toEqual(expected);
    }
  });

  it('reads own enumerable string keys only: inherited, non-enumerable and symbol keys are not floors', () => {
    const floors = Object.create({ inherited_one: 'restricted' }) as Record<string, unknown>;
    floors.own_one = 'standard';
    Object.defineProperty(floors, 'hidden_one', { value: 'restricted', enumerable: false });
    floors[Symbol('sym') as unknown as string] = 'restricted';
    // Non-enumerable keys must not count towards the limit of 100 either.
    for (let i = 0; i < MAX_PROTECTION_FLOORS; i += 1) {
      Object.defineProperty(floors, `hidden_${i}`, { value: 'routine', enumerable: false });
    }
    expect(parseProtectionSettings(withFloors(floors))).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [{ actionType: 'own_one', level: 'standard' }] },
    });
  });

  it('ignores inherited, non-enumerable and symbol-keyed properties of the top-level value', () => {
    const top = Object.create({ inherited_field: 1 }) as Record<string | symbol, unknown>;
    top.enabled = true;
    top.floors = {};
    Object.defineProperty(top, 'hidden_field', { value: 1, enumerable: false });
    top[Symbol('sym')] = 1;
    expect(parseProtectionSettings(top)).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [] },
    });
  });

  it('does not read inherited or hidden enabled/floors (a property lookup that walks the prototype turns it red)', () => {
    const inheritedEnabled = Object.create({ enabled: true });
    inheritedEnabled.floors = {};
    expect(parseProtectionSettings(inheritedEnabled)).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
    const inheritedFloors = Object.create({ floors: {} });
    inheritedFloors.enabled = true;
    expect(parseProtectionSettings(inheritedFloors)).toStrictEqual(
      refusal('floors-not-an-object', 'floors'),
    );
    const hiddenEnabled = { floors: {} };
    Object.defineProperty(hiddenEnabled, 'enabled', { value: true, enumerable: false });
    expect(parseProtectionSettings(hiddenEnabled)).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
  });

  it('accepts objects with no prototype, class instances and frozen objects', () => {
    const noProto = Object.assign(Object.create(null), {
      enabled: true,
      floors: Object.assign(Object.create(null), { send_quote: 'sensitive' }),
    });
    class Holder {
      enabled = false;
      floors = { send_quote: 'restricted' };
    }
    const frozen = deepFreeze({ enabled: true, floors: { send_quote: 'standard' } });
    expect(parseProtectionSettings(noProto)).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [{ actionType: 'send_quote', level: 'sensitive' }] },
    });
    expect(parseProtectionSettings(new Holder())).toStrictEqual({
      ok: true,
      settings: { enabled: false, floors: [{ actionType: 'send_quote', level: 'restricted' }] },
    });
    expect(parseProtectionSettings(frozen)).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [{ actionType: 'send_quote', level: 'standard' }] },
    });
  });

  it('treats the name of an inherited member as an ordinary action type when it is a valid one', () => {
    const parsed = JSON.parse('{"enabled":true,"floors":{"constructor":"restricted"}}');
    expect(parseProtectionSettings(parsed)).toStrictEqual({
      ok: true,
      settings: { enabled: true, floors: [{ actionType: 'constructor', level: 'restricted' }] },
    });
  });

  it('gives the same answer on a second call and leaves a deep-frozen argument as it was', () => {
    const input = deepFreeze({
      enabled: true,
      floors: { b_two: 'sensitive', a_one: 'restricted' },
    });
    const before = JSON.stringify(input);
    const first = parseProtectionSettings(input);
    parseProtectionSettings({ enabled: 'x' });
    const second = parseProtectionSettings(input);
    expect(second).toStrictEqual(first);
    expect(JSON.stringify(input)).toBe(before);
    expect(first.ok && first.settings.floors.map((f) => f.actionType)).toEqual(['a_one', 'b_two']);
  });
});

describe('parseProtectionSettings: action type pattern', () => {
  const longest = `a${'z'.repeat(127)}`;

  it('accepts 1 and 128 characters and every allowed character class', () => {
    expect(longest).toHaveLength(128);
    const accepted = [
      'a',
      'z',
      'a0',
      'a9',
      'a_',
      'a.',
      'a/',
      'a-',
      'z9_./-az',
      'send_quote',
      'reeve.tcpa/send_campaign',
      `a${'0'.repeat(127)}`,
      `a${'-'.repeat(127)}`,
      longest,
    ];
    for (const name of accepted) {
      const result = parseProtectionSettings(withFloors({ [name]: 'standard' }));
      expect(result, name).toStrictEqual({
        ok: true,
        settings: { enabled: true, floors: [{ actionType: name, level: 'standard' }] },
      });
    }
  });

  it('refuses 129 characters and the empty string with bad-action-type naming the key', () => {
    for (const name of [`${longest}z`, `a${'z'.repeat(200)}`, '']) {
      expect(parseProtectionSettings(withFloors({ [name]: 'standard' })), name).toStrictEqual(
        refusal('bad-action-type', name),
      );
    }
  });

  it('refuses a first character outside a-z (digit, underscore, dot, slash, dash, capital)', () => {
    for (const name of ['1a', '0', '_a', '.a', '/a', '-a', 'A', 'Z', 'A_quote', ' a', '*']) {
      expect(parseProtectionSettings(withFloors({ [name]: 'standard' })), name).toStrictEqual(
        refusal('bad-action-type', name),
      );
    }
  });

  it('refuses later characters outside the allowed set: capitals, space, other punctuation, control and non-ASCII', () => {
    for (const name of [
      'aB',
      'send_Quote',
      'a b',
      'a ',
      'a:b',
      'a*',
      'a?',
      'a\\b',
      'a@b',
      'a+b',
      'a,b',
      'a;b',
      'a\u00e9',
      'a\u0000',
      'a\t',
      'a\u{1F600}',
      '\uff41bc',
      'a\u212a',
      'a\u017f',
    ]) {
      expect(parseProtectionSettings(withFloors({ [name]: 'standard' })), name).toStrictEqual(
        refusal('bad-action-type', name),
      );
    }
  });

  it('refuses a trailing or embedded line break (an end-anchor that lets a final newline through turns it red)', () => {
    for (const name of ['send_quote\n', 'a\r', 'a\nb', 'a\u2028', '\na']) {
      expect(parseProtectionSettings(withFloors({ [name]: 'standard' })), name).toStrictEqual(
        refusal('bad-action-type', name),
      );
    }
  });

  it('refuses keys that look like inherited members or wildcards but do not match the pattern', () => {
    const parsed = JSON.parse('{"enabled":true,"floors":{"__proto__":"restricted"}}');
    expect(parseProtectionSettings(parsed)).toStrictEqual(refusal('bad-action-type', '__proto__'));
    expect(parseProtectionSettings(withFloors({ toString: 'restricted' }))).toStrictEqual(
      refusal('bad-action-type', 'toString'),
    );
    expect(parseProtectionSettings(withFloors({ '*': 'restricted' }))).toStrictEqual(
      refusal('bad-action-type', '*'),
    );
  });
});

describe('parseProtectionSettings: levels', () => {
  it('refuses every value that is not exactly one of the four level strings, naming the key', () => {
    for (const bad of [
      'Routine',
      'STANDARD',
      'Sensitive',
      'restricted ',
      ' restricted',
      '',
      'critical',
      'high',
      null,
      undefined,
      0,
      1,
      true,
      false,
      {},
      [],
      ['sensitive'],
      { level: 'sensitive' },
      new String('sensitive'),
    ]) {
      expect(parseProtectionSettings(withFloors({ send_quote: bad })), String(bad)).toStrictEqual(
        refusal('unknown-level', 'send_quote'),
      );
    }
  });

  it('refuses the names every object inherits as levels (a lookup by `in` or by index turns it red)', () => {
    for (const bad of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
      'valueOf',
      'isPrototypeOf',
    ]) {
      expect(parseProtectionSettings(withFloors({ send_quote: bad })), bad).toStrictEqual(
        refusal('unknown-level', 'send_quote'),
      );
    }
  });
});

describe('parseProtectionSettings: refusals before the floors', () => {
  it('refuses null, arrays and every non-object type with not-an-object and an empty field', () => {
    for (const bad of [
      null,
      undefined,
      [],
      [{ enabled: true, floors: {} }],
      0,
      1,
      Number.NaN,
      '',
      'enabled',
      '{"enabled":true,"floors":{}}',
      true,
      false,
      1n,
      Symbol('settings'),
      () => ({ enabled: true, floors: {} }),
      class Settings {},
    ]) {
      expect(parseProtectionSettings(bad), String(typeof bad)).toStrictEqual(
        refusal('not-an-object', ''),
      );
    }
  });

  it('names an unknown top-level field, however its value looks (including undefined)', () => {
    for (const [key, value] of [
      ['extra', 1],
      ['Enabled', true],
      ['FLOORS', {}],
      ['floor', {}],
      ['constructor', {}],
      ['toString', 'x'],
      ['hidden', undefined],
      ['', 1],
    ] as const) {
      const input = { enabled: true, floors: {}, [key]: value };
      expect(parseProtectionSettings(input), key).toStrictEqual(refusal('unknown-field', key));
    }
    const proto = JSON.parse('{"enabled":true,"floors":{},"__proto__":{"enabled":true}}');
    expect(parseProtectionSettings(proto)).toStrictEqual(refusal('unknown-field', '__proto__'));
  });

  it('names the first unknown field in code-unit order, not insertion, numeric or locale order', () => {
    // Insertion order is zeta, alpha, a, Z; Object.keys puts integer keys first, numerically.
    const input = { zeta: 1, alpha: 1, a: 1, Z: 1, enabled: true, floors: {} };
    expect(parseProtectionSettings(input)).toStrictEqual(refusal('unknown-field', 'Z'));
    expect(
      parseProtectionSettings({ '9': 1, '10': 1, '1000': 1, enabled: true, floors: {} }),
    ).toStrictEqual(refusal('unknown-field', '10'));
    expect(parseProtectionSettings({ enabled: true, floors: {}, b: 1, B: 1 })).toStrictEqual(
      refusal('unknown-field', 'B'),
    );
  });

  it('refuses enabled that is missing or not a boolean, with field enabled (truthiness turns it red)', () => {
    for (const bad of [undefined, null, 0, 1, '', 'true', 'false', 'yes', {}, [], [true], 1n]) {
      expect(parseProtectionSettings({ enabled: bad, floors: {} }), String(bad)).toStrictEqual(
        refusal('enabled-not-boolean', 'enabled'),
      );
    }
    expect(parseProtectionSettings({ floors: {} })).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
    expect(parseProtectionSettings({})).toStrictEqual(refusal('enabled-not-boolean', 'enabled'));
  });

  it('refuses floors that are missing, null, an array or not an object, with field floors', () => {
    for (const bad of [
      undefined,
      null,
      [],
      [['send_quote', 'sensitive']],
      'sensitive',
      0,
      1,
      true,
    ]) {
      expect(parseProtectionSettings({ enabled: true, floors: bad }), String(bad)).toStrictEqual(
        refusal('floors-not-an-object', 'floors'),
      );
    }
    expect(parseProtectionSettings({ enabled: false })).toStrictEqual(
      refusal('floors-not-an-object', 'floors'),
    );
  });

  it('accepts exactly 100 floors and refuses 101 with too-many-floors on field floors', () => {
    expect(MAX_PROTECTION_FLOORS).toBe(100);
    const at = parseProtectionSettings(withFloors(keyed(100)));
    expect(at.ok && at.settings.floors).toHaveLength(100);
    expect(parseProtectionSettings(withFloors(keyed(101)))).toStrictEqual(
      refusal('too-many-floors', 'floors'),
    );
    expect(parseProtectionSettings(withFloors(keyed(101), false))).toStrictEqual(
      refusal('too-many-floors', 'floors'),
    );
  });
});

describe('parseProtectionSettings: order of checks', () => {
  it('unknown-field comes before enabled-not-boolean and floors-not-an-object', () => {
    expect(parseProtectionSettings({ floors: {}, extra: 1 })).toStrictEqual(
      refusal('unknown-field', 'extra'),
    );
    expect(parseProtectionSettings({ enabled: 'yes', floors: null, extra: 1 })).toStrictEqual(
      refusal('unknown-field', 'extra'),
    );
  });

  it('enabled-not-boolean comes before floors-not-an-object and before floor contents', () => {
    expect(parseProtectionSettings({ enabled: 1, floors: null })).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
    expect(parseProtectionSettings({ floors: { Bad: 'nope' } })).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
  });

  it('the count of floors is checked before any key: 101 keys with a bad name and a bad level give too-many-floors', () => {
    const floors: Record<string, unknown> = { Bad: 'nope', aaa: 'nope' };
    Object.assign(floors, keyed(99));
    expect(Object.keys(floors)).toHaveLength(101);
    expect(parseProtectionSettings(withFloors(floors))).toStrictEqual(
      refusal('too-many-floors', 'floors'),
    );
  });

  it('for one key the name is checked before the value', () => {
    expect(parseProtectionSettings(withFloors({ Bad: 'nope' }))).toStrictEqual(
      refusal('bad-action-type', 'Bad'),
    );
  });

  it('keys are checked one at a time in ascending order: an earlier bad level beats a later bad name', () => {
    expect(parseProtectionSettings(withFloors({ b_ok: 'nope', 'c!': 'sensitive' }))).toStrictEqual(
      refusal('unknown-level', 'b_ok'),
    );
    expect(parseProtectionSettings(withFloors({ 'c!': 'sensitive', b_ok: 'nope' }))).toStrictEqual(
      refusal('unknown-level', 'b_ok'),
    );
  });

  it('keys are checked one at a time in ascending order: an earlier bad name beats a later bad level', () => {
    expect(parseProtectionSettings(withFloors({ 'b!': 'sensitive', c_ok: 'nope' }))).toStrictEqual(
      refusal('bad-action-type', 'b!'),
    );
    expect(parseProtectionSettings(withFloors({ c_ok: 'nope', 'b!': 'sensitive' }))).toStrictEqual(
      refusal('bad-action-type', 'b!'),
    );
  });

  it('among several bad keys the first in code-unit order decides (capital letters sort before lower case)', () => {
    expect(
      parseProtectionSettings(withFloors({ aaa: 'nope', Zed: 'sensitive', 'b!': 'x' })),
    ).toStrictEqual(refusal('bad-action-type', 'Zed'));
    // '-'(45) sorts before '1'(49) before '_'(95).
    expect(
      parseProtectionSettings(withFloors({ a_b: 'nope', 'a-b': 'nope', a1: 'nope' })),
    ).toStrictEqual(refusal('unknown-level', 'a-b'));
  });
});

describe('parseProtectionSettings: never throws and agrees with a reference model', () => {
  const ACTION_TYPE = /^[a-z][a-z0-9_./-]{0,127}$/;
  const SEED = 20261228;

  // A slow, obvious reading of the task's table, kept apart from the tests above.
  function reference(value: unknown): ParsedProtectionSettings {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return refusal('not-an-object', '');
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const stray = keys.find((key) => key !== 'enabled' && key !== 'floors');
    if (stray !== undefined) {
      return refusal('unknown-field', stray);
    }
    if (typeof record.enabled !== 'boolean') {
      return refusal('enabled-not-boolean', 'enabled');
    }
    const floors = record.floors;
    if (floors === null || typeof floors !== 'object' || Array.isArray(floors)) {
      return refusal('floors-not-an-object', 'floors');
    }
    const floorKeys = Object.keys(floors).sort();
    if (floorKeys.length > 100) {
      return refusal('too-many-floors', 'floors');
    }
    const out: { actionType: string; level: ReviewClass }[] = [];
    for (const key of floorKeys) {
      if (!ACTION_TYPE.test(key)) {
        return refusal('bad-action-type', key);
      }
      const level = (floors as Record<string, unknown>)[key];
      if (typeof level !== 'string' || !LEVELS.includes(level as ReviewClass)) {
        return refusal('unknown-level', key);
      }
      out.push({ actionType: key, level: level as ReviewClass });
    }
    return { ok: true, settings: { enabled: record.enabled, floors: out } };
  }

  const names = fc.constantFrom(
    'a',
    'send_quote',
    'reeve.tcpa/send_campaign',
    'a-b',
    'a_b',
    'a10',
    'a9',
    'constructor',
    'Bad',
    'Zed',
    'a b',
    'a\n',
    '',
    '9a',
    '__proto__',
    'toString',
    `a${'z'.repeat(128)}`,
  );
  const levels = fc.constantFrom<unknown>(
    ...LEVELS,
    'Routine',
    'constructor',
    '',
    null,
    undefined,
    1,
    {},
    ['sensitive'],
  );
  const floorsValue = fc.oneof(
    { weight: 8, arbitrary: fc.dictionary(names, levels, { maxKeys: 8 }) },
    { weight: 1, arbitrary: fc.constantFrom<unknown>(null, [], 'x', 0, undefined) },
  );
  const topKeys = fc.constantFrom('enabled', 'floors', 'extra', 'Z', 'a', '10', '9', 'constructor');
  const topValue = fc.oneof(
    { weight: 3, arbitrary: floorsValue },
    { weight: 3, arbitrary: fc.constantFrom<unknown>(true, false, 'true', 1, null, undefined) },
  );
  const settingsLike = fc
    .tuple(
      fc.dictionary(topKeys, topValue, { maxKeys: 5 }),
      fc.option(floorsValue, { nil: undefined }),
      fc.option(fc.boolean(), { nil: undefined }),
    )
    .map(([base, floors, enabled]) => {
      const out: Record<string, unknown> = { ...base };
      if (floors !== undefined) out.floors = floors;
      if (enabled !== undefined) out.enabled = enabled;
      return out;
    });

  it('returns exactly what the reference reading gives for structured settings-like values', () => {
    fc.assert(
      fc.property(settingsLike, (input) => {
        expect(parseProtectionSettings(input)).toStrictEqual(reference(input));
      }),
      { seed: SEED, numRuns: 1500 },
    );
  });

  it('never throws for arbitrary plain data and only ever returns a well-formed answer', () => {
    const reasons = [
      'not-an-object',
      'unknown-field',
      'enabled-not-boolean',
      'floors-not-an-object',
      'too-many-floors',
      'bad-action-type',
      'unknown-level',
    ];
    fc.assert(
      fc.property(fc.anything({ withBigInt: true, withDate: true, withMap: true }), (input) => {
        const result = parseProtectionSettings(input);
        if (result.ok) {
          const found = result.settings.floors.map((f) => f.actionType);
          expect(typeof result.settings.enabled).toBe('boolean');
          expect(found).toEqual([...found].sort());
          expect(new Set(found).size).toBe(found.length);
          expect(found.length).toBeLessThanOrEqual(100);
          for (const floor of result.settings.floors) {
            expect(floor.actionType).toMatch(ACTION_TYPE);
            expect(LEVELS).toContain(floor.level);
          }
        } else {
          expect(reasons).toContain(result.reason);
          expect(typeof result.field).toBe('string');
        }
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it('accepts every generated valid map and returns its entries sorted, whatever the insertion order', () => {
    const validName = fc
      .tuple(
        fc.constantFrom(...'abcxyz'.split('')),
        fc.array(fc.constantFrom(...'az09_./-'.split('')), { maxLength: 20 }),
      )
      .map(([head, tail]) => head + tail.join(''));
    fc.assert(
      fc.property(
        fc.dictionary(validName, fc.constantFrom(...LEVELS), { maxKeys: 100 }),
        fc.boolean(),
        (map, enabled) => {
          const expected = Object.entries(map)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([actionType, level]) => ({ actionType, level }));
          expect(parseProtectionSettings({ enabled, floors: map })).toStrictEqual({
            ok: true,
            settings: { enabled, floors: expected },
          });
        },
      ),
      { seed: SEED, numRuns: 500 },
    );
  });
});
