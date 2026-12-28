// Pure rules for tenant review floors. Nothing calls this module yet.
// Stored settings pair an enabled flag with a floors object keyed by action type,
// e.g. { enabled: true, floors: { send_quote: 'sensitive' } }.
// Tenants can only raise the classifier's baseline. This preserves its "rules
// can only escalate" guarantee even when a tenant chooses a weaker floor.
import type { ReviewClass } from './review-class.js';

export const MAX_PROTECTION_FLOORS = 100;

export type ProtectionFloor = {
  readonly actionType: string;
  readonly level: ReviewClass;
};

export type ProtectionSettings = {
  readonly enabled: boolean;
  readonly floors: readonly ProtectionFloor[];
};

export type ProtectionRefusal =
  | 'not-an-object'
  | 'unknown-field'
  | 'enabled-not-boolean'
  | 'floors-not-an-object'
  | 'too-many-floors'
  | 'bad-action-type'
  | 'unknown-level';

export type ParsedProtectionSettings =
  | { readonly ok: true; readonly settings: ProtectionSettings }
  | { readonly ok: false; readonly reason: ProtectionRefusal; readonly field: string };

export type ProtectionArgs = {
  readonly actionType: string;
  readonly baseline: ReviewClass;
  readonly settings: ProtectionSettings | null;
};

export type EffectiveProtection = {
  readonly actionType: string;
  readonly baseline: ReviewClass;
  readonly floor: ReviewClass | null;
  readonly level: ReviewClass;
  readonly source: 'baseline' | 'tenant-floor';
};

export type FloorChange = {
  readonly actionType: string;
  readonly from: ReviewClass | null;
  readonly to: ReviewClass | null;
  readonly kind: 'added' | 'raised' | 'lowered' | 'removed';
};

export type ProtectionChange = {
  readonly changes: readonly FloorChange[];
  readonly weakens: boolean;
};

const LEVELS: readonly ReviewClass[] = ['routine', 'standard', 'sensitive', 'restricted'];

export function protectionRank(level: ReviewClass): 0 | 1 | 2 | 3 {
  const rank = LEVELS.indexOf(level);
  if (rank === 0 || rank === 1 || rank === 2 || rank === 3) return rank;
  const detail = typeof level === 'string' ? JSON.stringify(level) : typeof level;
  throw new TypeError(`Unknown protection level: ${detail}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseProtectionSettings(value: unknown): ParsedProtectionSettings {
  // Check order matters because the operator sees the first refusal's reason and field.
  if (!isObject(value)) return { ok: false, reason: 'not-an-object', field: '' };

  const keys = Object.keys(value).sort();
  for (const field of keys) {
    if (field !== 'enabled' && field !== 'floors') {
      return { ok: false, reason: 'unknown-field', field };
    }
  }

  const enabled = keys.includes('enabled') ? value.enabled : undefined;
  if (typeof enabled !== 'boolean') {
    return { ok: false, reason: 'enabled-not-boolean', field: 'enabled' };
  }
  const raw = keys.includes('floors') ? value.floors : undefined;
  if (!isObject(raw)) {
    return { ok: false, reason: 'floors-not-an-object', field: 'floors' };
  }

  const actions = Object.keys(raw);
  if (actions.length > MAX_PROTECTION_FLOORS) {
    return { ok: false, reason: 'too-many-floors', field: 'floors' };
  }

  // Maps keep caller strings such as "constructor" distinct from inherited object members.
  const levels = new Map(Object.entries(raw));
  const floors: ProtectionFloor[] = [];
  for (const actionType of actions.sort()) {
    if (!/^[a-z][a-z0-9_./-]{0,127}$/.test(actionType)) {
      return { ok: false, reason: 'bad-action-type', field: actionType };
    }
    const stored = levels.get(actionType);
    const level = LEVELS.find((candidate) => candidate === stored);
    if (level === undefined) {
      return { ok: false, reason: 'unknown-level', field: actionType };
    }
    floors.push({ actionType, level });
  }
  return { ok: true, settings: { enabled, floors } };
}

function floorsInForce(settings: ProtectionSettings | null): Map<string, ReviewClass> {
  const floors = new Map<string, ReviewClass>();
  if (settings === null) return floors;

  for (const { actionType, level } of settings.floors) {
    // Fail closed even for a disabled floor or a duplicate that would lose.
    const rank = protectionRank(level);
    if (!settings.enabled) continue;
    const current = floors.get(actionType);
    if (current === undefined || rank > protectionRank(current)) floors.set(actionType, level);
  }
  return floors;
}

export function effectiveProtection({
  actionType,
  baseline,
  settings,
}: ProtectionArgs): EffectiveProtection {
  const baselineRank = protectionRank(baseline);
  const floor = floorsInForce(settings).get(actionType) ?? null;
  if (floor !== null && protectionRank(floor) > baselineRank) {
    return { actionType, baseline, floor, level: floor, source: 'tenant-floor' };
  }
  return { actionType, baseline, floor, level: baseline, source: 'baseline' };
}

export function compareProtectionSettings(
  before: ProtectionSettings | null,
  after: ProtectionSettings | null,
): ProtectionChange {
  const previous = floorsInForce(before);
  const next = floorsInForce(after);
  const actions = new Set([...previous.keys(), ...next.keys()]);
  const changes: FloorChange[] = [];

  for (const actionType of [...actions].sort()) {
    const from = previous.get(actionType) ?? null;
    const to = next.get(actionType) ?? null;
    if (from === to) continue;

    let kind: FloorChange['kind'];
    if (from === null) kind = 'added';
    else if (to === null) kind = 'removed';
    else kind = protectionRank(to) > protectionRank(from) ? 'raised' : 'lowered';
    changes.push({ actionType, from, to, kind });
  }

  const weakens = changes.some(({ kind }) => kind === 'lowered' || kind === 'removed');
  return { changes, weakens };
}
