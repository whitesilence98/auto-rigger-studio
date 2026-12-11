/**
 * lib/rigger/blendshapeMap.ts
 *
 * Maps arbitrary/dynamic uploaded-model morph target names to the 52
 * canonical ARKit blendshape names MediaPipe FaceLandmarker outputs, via:
 *   1. Exact match (model already uses ARKit names).
 *   2. Alias table (known non-ARKit vocabularies: VRM/Unity presets,
 *      snake_case/spaced ARKit variants).
 *   3. Fuzzy (Levenshtein-ratio) fallback for oddly-formatted but
 *      ARKit-rooted names.
 * Anything still unmatched is left for a manual-mapping UI.
 */

/** The 52 canonical ARKit blendshape names, as emitted by MediaPipe FaceLandmarker. */
export const ARKIT_BLENDSHAPE_NAMES: readonly string[] = [
  'eyeBlinkLeft', 'eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft',
  'eyeSquintLeft', 'eyeWideLeft',
  'eyeBlinkRight', 'eyeLookDownRight', 'eyeLookInRight', 'eyeLookOutRight', 'eyeLookUpRight',
  'eyeSquintRight', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawRight', 'jawOpen',
  'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthLeft', 'mouthRight',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthDimpleLeft', 'mouthDimpleRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight',
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'noseSneerLeft', 'noseSneerRight',
  'tongueOut',
];

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[\s_\-.]+/g, '');
}

/** Pre-normalized alias table: known non-ARKit vocab key → canonical ARKit name. */
const RAW_ALIASES: Record<string, string> = {
  // VRM 0.x / Unity "VRMBlendShapeProxy" presets (best-effort approximations;
  // vowel visemes map onto the closest mouth-open ARKit shape).
  blink: 'eyeBlinkLeft',
  blink_l: 'eyeBlinkLeft',
  blinkl: 'eyeBlinkLeft',
  blink_r: 'eyeBlinkRight',
  blinkr: 'eyeBlinkRight',
  a: 'jawOpen',
  i: 'mouthStretchLeft',
  u: 'mouthPucker',
  e: 'mouthStretchRight',
  o: 'mouthFunnel',
  joy: 'mouthSmileLeft',
  fun: 'mouthSmileRight',
  angry: 'browDownLeft',
  sorrow: 'browInnerUp',
  neutral: 'mouthClose',
  // Common CC4/Reallusion & generic export separators around ARKit names
  // (kept here for documentation; normalizeKey() already strips separators
  // for direct ARKit-name hits, so these only help when a config has
  // trailing qualifiers like "_l"/"_left" instead of the ARKit "Left" suffix).
  jaw_open: 'jawOpen',
  mouth_smile_l: 'mouthSmileLeft',
  mouth_smile_r: 'mouthSmileRight',
  eye_blink_l: 'eyeBlinkLeft',
  eye_blink_r: 'eyeBlinkRight',
};

const ALIAS_TABLE: Record<string, string> = Object.fromEntries(
  Object.entries(RAW_ALIASES).map(([k, v]) => [normalizeKey(k), v]),
);

/** Classic Levenshtein edit distance (zero dependencies, small inputs only). */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + cost,
      );
    }
    for (let j = 0; j <= n; j++) prev[j] = cur[j]!;
  }
  return prev[n]!;
}

function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

export interface BlendshapeMappingResult {
  /** ARKit name -> model's actual morph target key. */
  mapping: Map<string, string>;
  /** Model morph target keys that matched no ARKit name (candidates for manual mapping). */
  unmatchedModelKeys: string[];
}

const FUZZY_THRESHOLD = 0.75;

/**
 * Builds an ARKit-name -> model-morph-target-key mapping for a dynamic,
 * arbitrarily-named uploaded model. Pure function, safe to memoize on `dict`.
 */
export function buildBlendshapeMapping(
  dict: Record<string, number>,
): BlendshapeMappingResult {
  const modelKeys = Object.keys(dict);
  const normalizedModelKeys = modelKeys.map((k) => ({ key: k, norm: normalizeKey(k) }));
  const claimed = new Set<string>();
  const mapping = new Map<string, string>();

  // 1. Exact match + 2. alias table
  for (const arkitName of ARKIT_BLENDSHAPE_NAMES) {
    if (dict[arkitName] !== undefined) {
      mapping.set(arkitName, arkitName);
      claimed.add(arkitName);
      continue;
    }
    const normArkit = normalizeKey(arkitName);
    const aliasHit = normalizedModelKeys.find(
      ({ key, norm }) => !claimed.has(key) && (ALIAS_TABLE[norm] === arkitName || norm === normArkit),
    );
    if (aliasHit) {
      mapping.set(arkitName, aliasHit.key);
      claimed.add(aliasHit.key);
    }
  }

  // Also resolve model keys whose *alias* points at an ARKit name not yet claimed
  // (covers VRM preset keys like "Blink"/"A" that aren't literal ARKit substrings).
  for (const { key, norm } of normalizedModelKeys) {
    if (claimed.has(key)) continue;
    const aliasTarget = ALIAS_TABLE[norm];
    if (aliasTarget && !mapping.has(aliasTarget)) {
      mapping.set(aliasTarget, key);
      claimed.add(key);
    }
  }

  // 3. Fuzzy fallback for remaining unmapped ARKit names
  for (const arkitName of ARKIT_BLENDSHAPE_NAMES) {
    if (mapping.has(arkitName)) continue;
    const normArkit = normalizeKey(arkitName);
    let best: { key: string; score: number } | null = null;
    for (const { key, norm } of normalizedModelKeys) {
      if (claimed.has(key)) continue;
      const score = similarity(norm, normArkit);
      if (score >= FUZZY_THRESHOLD && (!best || score > best.score)) {
        best = { key, score };
      }
    }
    if (best) {
      mapping.set(arkitName, best.key);
      claimed.add(best.key);
    }
  }

  const unmatchedModelKeys = modelKeys.filter((k) => !claimed.has(k));
  return { mapping, unmatchedModelKeys };
}
