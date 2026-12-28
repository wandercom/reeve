import { describe, expect, it } from 'vitest';
import {
  MAX_PROTECTION_FLOORS,
  type ParsedProtectionSettings,
  type ProtectionFloor,
  type ProtectionRefusal,
  type ProtectionSettings,
  compareProtectionSettings,
  effectiveProtection,
  parseProtectionSettings,
  protectionRank,
} from '../../src/domain/protection-level.js';
import { REVIEW_CLASSES, type ReviewClass } from '../../src/domain/review-class.js';

// Independent tests for the three review findings on pull request 96.
// Authority: regression (each guards a finding the reviewer made).
// Every expected value is a direct consequence of rulings R1 (a refusal is not replaced by an
// exception from a value the parser did not need), R2 (rank order is the order of
// REVIEW_CLASSES) and R3 (the two typed functions refuse a floor they cannot rank).

function refusal(reason: ProtectionRefusal, field: string): ParsedProtectionSettings {
  return { ok: false, reason, field };
}

function floor(actionType: string, level: ReviewClass): ProtectionFloor {
  return { actionType, level };
}

// A floor whose level the type forbids, handed over the way a bad caller would.
function floorWith(actionType: string, level: unknown): ProtectionFloor {
  return { actionType, level } as unknown as ProtectionFloor;
}

function settings(enabled: boolean, ...floors: ProtectionFloor[]): ProtectionSettings {
  return { enabled, floors };
}

// ---------------------------------------------------------------------------------------------
// Finding 1 (R1): the parser reads a value only when the check it has reached needs it.
// A planted value is an own enumerable accessor whose getter records that it ran and throws.
// ---------------------------------------------------------------------------------------------

const UNNEEDED_READ = new Error('a value the checks up to the refusal did not need was read');

function plant(target: Record<string, unknown>, key: string, reads: string[]): void {
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get() {
      reads.push(key);
      throw UNNEEDED_READ;
    },
  });
}

describe('finding 1: parseProtectionSettings refuses without reading values it does not need', () => {
  const floorCases: {
    name: string;
    build: (reads: string[]) => Record<string, unknown>;
    expected: ParsedProtectionSettings;
  }[] = [
    {
      name: 'a later key holds the throwing value; an earlier key has a bad name',
      build: (reads) => {
        const floors: Record<string, unknown> = {};
        plant(floors, 'zz_late', reads);
        floors.Bad = 'sensitive';
        return floors;
      },
      expected: refusal('bad-action-type', 'Bad'),
    },
    {
      name: 'a later key holds the throwing value; an earlier key has a bad level',
      build: (reads) => {
        const floors: Record<string, unknown> = {};
        plant(floors, 'zz_late', reads);
        floors.a_one = 'nope';
        return floors;
      },
      expected: refusal('unknown-level', 'a_one'),
    },
    {
      name: 'the refused key itself holds the throwing value and its name is the fault',
      build: (reads) => {
        const floors: Record<string, unknown> = {};
        plant(floors, 'Bad', reads);
        return floors;
      },
      expected: refusal('bad-action-type', 'Bad'),
    },
    {
      name: 'a valid key passes, then the refused key and every key after it hold throwing values',
      build: (reads) => {
        const floors: Record<string, unknown> = {};
        plant(floors, 'c_ok', reads);
        plant(floors, 'b!', reads);
        floors.a_ok = 'standard';
        return floors;
      },
      expected: refusal('bad-action-type', 'b!'),
    },
  ];

  // Falsifier: reading every value up front (Object.entries, Object.values, a copy of floors),
  // or reading a key's value before its name is checked, throws here instead of refusing.
  it.each(floorCases)('inside floors: $name', ({ build, expected }) => {
    const reads: string[] = [];
    const result = parseProtectionSettings({ enabled: true, floors: build(reads) });
    expect(result).toStrictEqual(expected);
    expect(reads).toEqual([]);
  });

  // Controls, believed to hold already: the earlier checks stay ahead of every value read.
  // Falsifier: reading `enabled` or `floors` before unknown-field is decided, `floors` before
  // enabled is checked, or any floor value before the count is checked.
  it('above floors: unknown-field, enabled-not-boolean and too-many-floors come before values they do not need', () => {
    const strayReads: string[] = [];
    const stray: Record<string, unknown> = { extra: 1 };
    plant(stray, 'enabled', strayReads);
    plant(stray, 'floors', strayReads);
    expect(parseProtectionSettings(stray)).toStrictEqual(refusal('unknown-field', 'extra'));
    expect(strayReads).toEqual([]);

    const enabledReads: string[] = [];
    const notBoolean: Record<string, unknown> = { enabled: 'yes' };
    plant(notBoolean, 'floors', enabledReads);
    expect(parseProtectionSettings(notBoolean)).toStrictEqual(
      refusal('enabled-not-boolean', 'enabled'),
    );
    expect(enabledReads).toEqual([]);

    const countReads: string[] = [];
    const tooMany: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_PROTECTION_FLOORS; i += 1) {
      plant(tooMany, `act_${i}`, countReads);
    }
    expect(Object.keys(tooMany)).toHaveLength(MAX_PROTECTION_FLOORS + 1);
    expect(parseProtectionSettings({ enabled: false, floors: tooMany })).toStrictEqual(
      refusal('too-many-floors', 'floors'),
    );
    expect(countReads).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Finding 2 (R2): the rank order is the order of REVIEW_CLASSES.
// ---------------------------------------------------------------------------------------------

describe('finding 2: levels stay in step with REVIEW_CLASSES', () => {
  // Falsifier: a level added, removed or moved in REVIEW_CLASSES and not in the module's own list.
  it('protectionRank of the i-th member of REVIEW_CLASSES is i, and every member has a rank', () => {
    expect(REVIEW_CLASSES.length).toBeGreaterThan(0);
    REVIEW_CLASSES.forEach((level, index) => {
      expect(protectionRank(level), level).toBe(index);
    });
  });

  // Falsifier: a member of REVIEW_CLASSES that the parser does not accept as a floor level.
  it('every member of REVIEW_CLASSES is accepted as a floor level and kept as given', () => {
    for (const level of REVIEW_CLASSES) {
      const result = parseProtectionSettings({ enabled: true, floors: { a_x: level } });
      expect(result, level).toStrictEqual({
        ok: true,
        settings: { enabled: true, floors: [{ actionType: 'a_x', level }] },
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Finding 3 (R3): the typed functions throw TypeError for a floor whose level cannot be ranked,
// whether or not the settings are enabled, whatever the floor's action type, and whether or not
// it would win. `build(level)` makes the fixture; the control builds it with a valid level and
// must not throw, so a TypeError in the red case comes from the bad level and nothing else.
// ---------------------------------------------------------------------------------------------

const UNRANKABLE: readonly unknown[] = [
  'Sensitive',
  'RESTRICTED',
  '',
  'critical',
  'constructor',
  undefined,
  null,
  2,
  {},
];

describe('finding 3: effectiveProtection refuses a floor it cannot rank', () => {
  const cases: { name: string; build: (level: unknown) => ProtectionSettings }[] = [
    {
      name: 'disabled settings, floor for the asked action type',
      build: (l) => settings(false, floorWith('a_x', l)),
    },
    {
      name: 'enabled settings, floor for the asked action type',
      build: (l) => settings(true, floorWith('a_x', l)),
    },
    {
      name: 'enabled, floor for another action type',
      build: (l) => settings(true, floor('a_x', 'standard'), floorWith('b_y', l)),
    },
    {
      name: 'disabled, floor for another action type',
      build: (l) => settings(false, floor('a_x', 'standard'), floorWith('b_y', l)),
    },
    {
      name: 'enabled, would lose to a higher valid entry for the same action type',
      build: (l) => settings(true, floor('a_x', 'restricted'), floorWith('a_x', l)),
    },
    {
      name: 'enabled, listed before the valid entry that wins',
      build: (l) => settings(true, floorWith('a_x', l), floor('a_x', 'restricted')),
    },
    {
      name: 'disabled, would lose to a higher valid entry for the same action type',
      build: (l) => settings(false, floor('a_x', 'restricted'), floorWith('a_x', l)),
    },
  ];

  // Falsifier: skipping the check when `enabled` is false, checking only the asked action type,
  // checking only the winning entry, or checking nothing when the baseline cannot be raised.
  it.each(cases)('$name', ({ build }) => {
    for (const baseline of ['routine', 'restricted'] as const) {
      expect(
        () => effectiveProtection({ actionType: 'a_x', baseline, settings: build('standard') }),
        `control, baseline ${baseline}`,
      ).not.toThrow();
      for (const level of UNRANKABLE) {
        expect(
          () => effectiveProtection({ actionType: 'a_x', baseline, settings: build(level) }),
          `${baseline} / ${JSON.stringify(level)}`,
        ).toThrow(TypeError);
      }
    }
  });
});

describe('finding 3: compareProtectionSettings refuses a floor it cannot rank, on either side', () => {
  const cases: {
    name: string;
    build: (level: unknown) => [ProtectionSettings | null, ProtectionSettings | null];
  }[] = [
    {
      name: 'before is enabled and holds it; after is null',
      build: (l) => [settings(true, floorWith('a_x', l)), null],
    },
    {
      name: 'before is disabled and holds it; after is enabled',
      build: (l) => [settings(false, floorWith('a_x', l)), settings(true)],
    },
    {
      name: 'after is enabled and holds it; before is null',
      build: (l) => [null, settings(true, floorWith('a_x', l))],
    },
    {
      name: 'after is disabled and holds it; before is enabled',
      build: (l) => [
        settings(true, floor('a_x', 'standard')),
        settings(false, floorWith('b_y', l)),
      ],
    },
    {
      name: 'it is for an action type that no side compares differently',
      build: (l) => [
        settings(true, floor('a_x', 'standard'), floorWith('b_y', l)),
        settings(true, floor('a_x', 'standard'), floorWith('b_y', l)),
      ],
    },
    {
      name: 'it would lose to a higher valid entry on the before side',
      build: (l) => [
        settings(true, floor('a_x', 'restricted'), floorWith('a_x', l)),
        settings(true, floor('a_x', 'restricted')),
      ],
    },
    {
      name: 'it would lose to a higher valid entry on the after side',
      build: (l) => [
        settings(true, floor('a_x', 'restricted')),
        settings(false, floorWith('a_x', l), floor('a_x', 'restricted')),
      ],
    },
  ];

  // Falsifier: validating only one side, only enabled settings, or only entries that change the
  // result.
  it.each(cases)('$name', ({ build }) => {
    expect(() => compareProtectionSettings(...build('standard')), 'control').not.toThrow();
    for (const level of UNRANKABLE) {
      expect(() => compareProtectionSettings(...build(level)), JSON.stringify(level)).toThrow(
        TypeError,
      );
    }
  });
});
