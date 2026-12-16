export type SquashStretchConfig = {
  enabled?: boolean;
  intensity?: number;
  anticipation?: number;
  stretch?: number;
  rebound?: number;
  settleFraction?: number;
  preserveVolume?: boolean;
};

export type ClayMotionSample = {
  moveProgress: number | null;
  heightOffset: number;
  sx: number;
  sy: number;
  sz: number;
  phase: 'idle' | 'anticipation' | 'takeoff' | 'apex' | 'descent' | 'contact' | 'rebound' | 'settle';
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

export function isRigidActorKind(kind: string, hasHeadOrEyes: boolean): boolean {
  if (kind === 'cube' || kind === 'sphere' || kind === 'cylinder' || kind === 'tree' || kind === 'flower' || kind === 'robot') {
    return true;
  }
  if (kind === 'custom') {
    return !hasHeadOrEyes;
  }
  return false;
}

/**
 * Pure, stateless, FPS-independent squash-and-stretch & grounded landing evaluator.
 * Evaluates strictly from normalized shot time u in [0, 1] (zero dependency on prior frames).
 * Anchor is local y = 0 (foot contact plane), preserving volume via sx = sz = 1 / sqrt(sy).
 */
export function evaluateClayMotion(
  uRaw: number,
  params: {
    jump: number;
    fromY: number;
    toY: number;
    rigid: boolean;
    lowGravity?: boolean;
    config?: SquashStretchConfig | null;
  },
): ClayMotionSample {
  const neutral: ClayMotionSample = {moveProgress: null, heightOffset: 0, sx: 1, sy: 1, sz: 1, phase: 'idle'};
  const cfg = params.config;
  if (!cfg?.enabled) return neutral;

  const u = clamp01(uRaw);
  const {jump, fromY, toY, rigid, lowGravity} = params;
  // Relative to terrain: an airborne endpoint must not trigger a landing.
  if (Math.abs(toY) > 0.05) return neutral;
  const preserveVol = cfg.preserveVolume !== false;
  const makeScale = (syVal: number) => {
    const sy = Math.max(0.55, Math.min(1.45, syVal));
    const xz = preserveVol ? 1 / Math.sqrt(sy) : 1;
    return {sx: xz, sy, sz: xz};
  };

  // Case 1: Jump arc (takeoff -> flight -> landing contact -> squash -> small rebound -> settle)
  if (jump > 0.02) {
    const anticEnd = rigid || Math.abs(fromY) > 0.05 ? 0 : 0.11;
    const settleFrac = Math.max(0.14, Math.min(0.36, cfg.settleFraction ?? 0.24));
    const landU = 1.0 - settleFrac;

    // Horizontal progress stays locked during anticipation & landing settle (zero foot sliding!)
    let moveProgress: number;
    if (u <= anticEnd) moveProgress = 0;
    else if (u >= landU) moveProgress = 1;
    else moveProgress = smooth((u - anticEnd) / (landU - anticEnd));

    // Parabolic flight arc with real gravity feel (fast launch/impact, floaty apex)
    let heightOffset = 0;
    if (u > anticEnd && u < landU) {
      const flightT = (u - anticEnd) / (landU - anticEnd);
      heightOffset = jump * 4 * flightT * (1 - flightT);
    }

    if (rigid) {
      return {
        moveProgress,
        heightOffset,
        sx: 1,
        sy: 1,
        sz: 1,
        phase: u < landU ? 'apex' : 'settle',
      };
    }

    // Scale intensity by jump height & gravity context (low gravity softens slightly without disappearing)
    const amp = Math.max(0.42, Math.min(1.18, Math.sqrt(jump / 1.0)));
    const gravScale = lowGravity ? 0.88 : 1.0;
    const impactMax = (cfg.intensity ?? 0.22) * amp * gravScale;
    const anticMax = (cfg.anticipation ?? 0.09) * amp * gravScale;
    const stretchMax = (cfg.stretch ?? 0.13) * amp * gravScale;
    const reboundMax = (cfg.rebound ?? 0.065) * amp * gravScale;

    if (u < anticEnd) {
      // Short crouch anticipation before push-off, feet anchored at y = 0
      const k = Math.sin(Math.PI * (u / anticEnd));
      const sc = makeScale(1 - anticMax * k);
      return {moveProgress, heightOffset: 0, ...sc, phase: 'anticipation'};
    }

    if (u < landU) {
      const flightT = (u - anticEnd) / (landU - anticEnd);
      let sy = 1;
      let phase: ClayMotionSample['phase'] = 'apex';
      if (flightT < 0.36) {
        // Upward push-off stretch
        const k = Math.sin(Math.PI * (flightT / 0.36));
        sy = 1 + stretchMax * k;
        phase = 'takeoff';
      } else if (flightT > 0.66) {
        // Downward acceleration stretch approaching ground
        const k = Math.sin(Math.PI * ((flightT - 0.66) / 0.34));
        sy = 1 + stretchMax * 0.78 * k;
        phase = 'descent';
      }
      const sc = makeScale(sy);
      return {moveProgress, heightOffset, ...sc, phase};
    }

    // Post-contact recovery: u in [landU, 1.0], feet anchored firmly at heightOffset = 0
    const postT = (u - landU) / Math.max(1e-4, 1 - landU);
    if (postT < 0.42) {
      // Impact compression peaking sharply around postT = 0.20 (right after touchdown)
      const k = Math.sin(Math.PI * (postT / 0.42));
      const sc = makeScale(1 - impactMax * k);
      return {moveProgress: 1, heightOffset: 0, ...sc, phase: 'contact'};
    }
    if (postT < 0.78) {
      // Small elastic rebound
      const k = Math.sin(Math.PI * ((postT - 0.42) / 0.36));
      const sc = makeScale(1 + reboundMax * k);
      return {moveProgress: 1, heightOffset: 0, ...sc, phase: 'rebound'};
    }
    // Gentle damped micro-settle returning cleanly to exact (1, 1, 1) at u = 1
    const settleT = (postT - 0.78) / 0.22;
    const damp = Math.sin(Math.PI * settleT) * (1 - settleT);
    const sc = makeScale(1 - impactMax * 0.14 * damp);
    return {moveProgress: 1, heightOffset: 0, ...sc, phase: 'settle'};
  }

  // Case 2: Pure descent onto ground
  if (fromY > toY + 0.15) {
    const settleFrac = Math.max(0.14, Math.min(0.32, cfg.settleFraction ?? 0.22));
    const landU = 1.0 - settleFrac;
    const moveProgress = u >= landU ? 1 : smooth(u / landU);
    if (rigid) {
      // Rigid capsules/vehicles touch down smoothly without stretching or oscillating underground.
      return {moveProgress, heightOffset: 0, sx: 1, sy: 1, sz: 1, phase: u < landU ? 'descent' : 'settle'};
    }
    const drop = fromY - toY;
    const amp = Math.max(0.45, Math.min(1.15, Math.sqrt(drop / 1.2)));
    const gravScale = lowGravity ? 0.88 : 1.0;
    const impactMax = (cfg.intensity ?? 0.22) * amp * gravScale;
    const reboundMax = (cfg.rebound ?? 0.065) * amp * gravScale;
    if (u < landU) {
      const k = Math.sin(Math.PI * clamp01((u - 0.3) / (landU - 0.3)));
      const sc = makeScale(1 + (cfg.stretch ?? 0.12) * 0.6 * amp * k);
      return {moveProgress, heightOffset: 0, ...sc, phase: 'descent'};
    }
    const postT = (u - landU) / Math.max(1e-4, 1 - landU);
    if (postT < 0.48) {
      const k = Math.sin(Math.PI * (postT / 0.48));
      return {moveProgress: 1, heightOffset: 0, ...makeScale(1 - impactMax * k), phase: 'contact'};
    }
    if (postT < 0.82) {
      const k = Math.sin(Math.PI * ((postT - 0.48) / 0.34));
      return {moveProgress: 1, heightOffset: 0, ...makeScale(1 + reboundMax * k), phase: 'rebound'};
    }
    return {moveProgress: 1, heightOffset: 0, sx: 1, sy: 1, sz: 1, phase: 'settle'};
  }

  // Case 3: Stationary, mid-air without landing, or pure flat move -> ZERO deformation!
  return neutral;
}
