# Tenant protection levels

Nothing calls `src/domain/protection-level.ts` yet. It reads tenant settings and
computes review levels without accessing the policy store or classifier.

A tenant can only raise an action’s level. The caller supplies the baseline.
The highest enabled floor for that exact action type wins only if it outranks
the baseline. A tie keeps the baseline as the source.

Run these examples from the repository root with Node 24.

## Rank a level

Ranks increase from `routine` (0) through `standard` (1) and `sensitive` (2) to `restricted` (3).

```sh
mise x node@24.24.0 -- node --input-type=module <<'EOF'
import { protectionRank } from './src/domain/protection-level.ts';
console.log(protectionRank('sensitive'));
EOF
```

```text
2
```

## Parse stored settings

The stored object maps up to 100 action types to levels. Parsing returns a sorted array.

```sh
mise x node@24.24.0 -- node --input-type=module <<'EOF'
import { parseProtectionSettings } from './src/domain/protection-level.ts';
console.log(JSON.stringify(parseProtectionSettings({
  enabled: true, floors: { send_quote: 'sensitive' }
})));
EOF
```

```text
{"ok":true,"settings":{"enabled":true,"floors":[{"actionType":"send_quote","level":"sensitive"}]}}
```

## Identify the first invalid field

The parser checks floors even when settings are disabled. Level names are case-sensitive.
The parser reads only the values it needs to identify the first invalid field.

```sh
mise x node@24.24.0 -- node --input-type=module <<'EOF'
import { parseProtectionSettings } from './src/domain/protection-level.ts';
console.log(JSON.stringify(parseProtectionSettings({
  enabled: false, floors: { send_quote: 'Sensitive' }
})));
EOF
```

```text
{"ok":false,"reason":"unknown-level","field":"send_quote"}
```

## Apply a floor

`effectiveProtection` and `compareProtectionSettings` throw `TypeError` for any unknown
floor level, even when settings are disabled or the floor would not apply.

```sh
mise x node@24.24.0 -- node --input-type=module <<'EOF'
import { effectiveProtection } from './src/domain/protection-level.ts';
const actionType = 'send_quote';
const settings = { enabled: true, floors: [{ actionType, level: 'sensitive' }] };
console.log(JSON.stringify(effectiveProtection({ actionType, baseline: 'standard', settings })));
EOF
```

```text
{"actionType":"send_quote","baseline":"standard","floor":"sensitive","level":"sensitive","source":"tenant-floor"}
```

## Detect a weaker policy

Removing or lowering any active floor sets `weakens` to true. Disabling settings removes
all active floors, even though the stored list stays intact.

```sh
mise x node@24.24.0 -- node --input-type=module <<'EOF'
import { compareProtectionSettings } from './src/domain/protection-level.ts';
const floors = [{ actionType: 'send_quote', level: 'sensitive' }];
console.log(JSON.stringify(compareProtectionSettings(
  { enabled: true, floors }, { enabled: false, floors }
)));
EOF
```

```text
{"changes":[{"actionType":"send_quote","from":"sensitive","to":null,"kind":"removed"}],"weakens":true}
```
