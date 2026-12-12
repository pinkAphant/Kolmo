import {
  RAIL_SOCKETS,
  validateLauncherSpec,
  type AttachmentSpec,
  type LauncherSpec,
  type RailSocketName,
  type Vec3Tuple,
} from "./schema.js";

export interface LauncherInput {
  trigger: boolean;
  reload?: boolean;
}

export interface LaunchEvent {
  readonly launcherId: string;
  readonly ammoId: string;
  readonly muzzleLocal: Vec3Tuple;
  readonly ejectLocal: Vec3Tuple | null;
  readonly recoilImpulseNs: number;
}

export interface LauncherState {
  readonly spec: LauncherSpec;
  ammoInMag: number;
  cooldownSec: number;
  reloadRemainingSec: number;
  /** 0 = closed/resting, 1 = full rearward bolt/pump stroke */
  cyclePhase: number;
  totalFired: number;
}

export function createLauncherState(spec: LauncherSpec): LauncherState {
  validateLauncherSpec(spec);
  return {
    spec,
    ammoInMag: spec.magazineCapacity,
    cooldownSec: 0,
    reloadRemainingSec: 0,
    cyclePhase: 0,
    totalFired: 0,
  };
}

function updateCyclePhase(cooldownSec: number, cyclePeriod: number): number {
  if (cooldownSec <= 0) return 0;
  const ratio = Math.min(1, cooldownSec / cyclePeriod);
  const phase = 0.5 * (1 - Math.cos(2 * Math.PI * ratio));
  return phase <= 1e-15 ? 0 : phase;
}

export function stepLauncher(
  state: LauncherState,
  input: LauncherInput,
  dt: number,
): LaunchEvent | null {
  if (!Number.isFinite(dt) || dt <= 0) return null;
  const prevCooldown = state.cooldownSec;
  const wasReloading = state.reloadRemainingSec > 0;
  if (state.cooldownSec > 0) {
    state.cooldownSec = Math.max(0, state.cooldownSec - dt);
  }
  if (state.reloadRemainingSec > 0) {
    state.reloadRemainingSec = Math.max(0, state.reloadRemainingSec - dt);
    if (state.reloadRemainingSec === 0) state.ammoInMag = state.spec.magazineCapacity;
  } else if (input.reload && state.ammoInMag < state.spec.magazineCapacity) {
    state.reloadRemainingSec = state.spec.reloadSec;
    if (state.reloadRemainingSec === 0) state.ammoInMag = state.spec.magazineCapacity;
  }
  const cyclePeriod = 1 / state.spec.fireRateHz;
  if (input.trigger && state.reloadRemainingSec === 0 && state.cooldownSec === 0) {
    if (state.ammoInMag > 0) {
      const rawCarry = prevCooldown > 0 && !wasReloading ? Math.max(0, dt - prevCooldown) : 0;
      const carry = Math.min(rawCarry, cyclePeriod * 0.999);
      state.ammoInMag -= 1;
      state.totalFired += 1;
      state.cooldownSec = Math.max(0, cyclePeriod - carry);
      state.cyclePhase = updateCyclePhase(state.cooldownSec, cyclePeriod);
      return {
        launcherId: state.spec.id,
        ammoId: state.spec.ammoId,
        muzzleLocal: state.spec.sockets.muzzle!,
        ejectLocal: state.spec.sockets.eject_port ?? null,
        recoilImpulseNs: state.spec.recoilImpulseNs,
      };
    }
    state.reloadRemainingSec = state.spec.reloadSec;
    if (state.reloadRemainingSec === 0) {
      state.ammoInMag = state.spec.magazineCapacity;
    }
  }
  state.cyclePhase = updateCyclePhase(state.cooldownSec, cyclePeriod);
  return null;
}

export function attachModule(spec: LauncherSpec, attachment: AttachmentSpec): LauncherSpec {
  if (!attachment.id || typeof attachment.id !== "string" || attachment.id.trim().length === 0) {
    throw new Error("AttachmentSpec: missing id");
  }
  if (!(RAIL_SOCKETS as readonly string[]).includes(attachment.rail)) {
    throw new RangeError(`AttachmentSpec(${attachment.id}): invalid rail "${String(attachment.rail)}"`);
  }
  if (!Number.isFinite(attachment.massKg) || attachment.massKg < 0) {
    throw new RangeError(`AttachmentSpec(${attachment.id}): massKg must be finite and >= 0`);
  }
  return {
    ...spec,
    attachments: {
      ...spec.attachments,
      [attachment.rail]: attachment,
    },
  };
}

export function detachModule(spec: LauncherSpec, rail: RailSocketName): LauncherSpec {
  const next = { ...spec.attachments };
  delete next[rail];
  return { ...spec, attachments: next };
}
