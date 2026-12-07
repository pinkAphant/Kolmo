import {
    GENE_FIELDS,
    formatKolmogorovGene,
    unpackKolmogorovGene,
} from "./gene.js";
import { bakeDriveCurveLuts, evaluateCurveLUT } from "./curves.js";

export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function randomUint32(rng: () => number): number {
    const hi = Math.floor(rng() * 0x10000) & 0xffff;
    const lo = Math.floor(rng() * 0x10000) & 0xffff;
    return ((hi << 16) | lo) >>> 0;
}

export function createInitialPopulation(
    seed: number,
    popSize = 10,
    injectedGenes: readonly number[] = [],
): Uint32Array {
    const rng = mulberry32(seed ^ 0x9e3779b9);
    const out = new Uint32Array(popSize);
    const seen = new Set<number>();
    let cursor = 0;

    for (let i = 0; i < injectedGenes.length && cursor < Math.min(2, popSize); i++) {
        const g = injectedGenes[i]! >>> 0;
        if (!seen.has(g)) {
            out[cursor++] = g;
            seen.add(g);
        }
    }
    while (cursor < popSize) {
        const g = randomUint32(rng);
        if (!seen.has(g)) {
            out[cursor++] = g;
            seen.add(g);
        }
    }
    return out;
}

export function crossoverGenes(parentA: number, parentB: number, rng: () => number): number {
    let child = 0;
    for (let i = 0; i < GENE_FIELDS.length; i++) {
        const f = GENE_FIELDS[i]!;
        const mask = ((1 << f.bits) - 1) >>> 0;
        const src = rng() < 0.5 ? parentA : parentB;
        const val = (src >>> f.shift) & mask;
        child = (child | ((val << f.shift) >>> 0)) >>> 0;
    }
    return child >>> 0;
}

export function mutateGene(gene: number, mutationRate: number, rng: () => number): number {
    let out = gene >>> 0;
    for (let i = 0; i < GENE_FIELDS.length; i++) {
        if (rng() >= mutationRate) continue;
        const f = GENE_FIELDS[i]!;
        const maxVal = (1 << f.bits) - 1;
        const clearMask = (~((maxVal << f.shift) >>> 0)) >>> 0;
        let val = (out >>> f.shift) & maxVal;
        if (f.scalar && maxVal > 1 && rng() < 0.75) {
            const delta = rng() < 0.5 ? -1 : 1;
            val = Math.max(0, Math.min(maxVal, val + delta));
        } else {
            val = Math.floor(rng() * (maxVal + 1)) & maxVal;
        }
        out = ((out & clearMask) | ((val << f.shift) >>> 0)) >>> 0;
    }
    return out >>> 0;
}

export interface BreedOptions {
    readonly eliteCount?: number;
    readonly immigrantCount?: number;
    readonly mutationRate?: number;
    readonly crossoverProb?: number;
    readonly tournamentK?: number;
    readonly injectedGenes?: readonly number[];
}

export function breedNextGeneration(
    genes: Uint32Array,
    fitness: Float32Array,
    rngSeed: number,
    options: BreedOptions = {},
): { nextGenes: Uint32Array; elites: Uint32Array } {
    const n = genes.length;
    const rng = mulberry32(rngSeed >>> 0);
    const eliteCount = Math.min(options.eliteCount ?? 2, n);
    const immigrantBudget = Math.min(options.immigrantCount ?? 2, Math.max(0, n - eliteCount));
    const mutationRate = options.mutationRate ?? 0.08;
    const crossoverProb = options.crossoverProb ?? 0.85;
    const k = Math.max(2, Math.min(options.tournamentK ?? 3, n));

    const order = Array.from({ length: n }, (_, i) => i).sort(
        (a, b) => (fitness[b] ?? 0) - (fitness[a] ?? 0),
    );
    const nextGenes = new Uint32Array(n);
    const elites = new Uint32Array(eliteCount);
    const used = new Set<number>();
    let slot = 0;

    for (let i = 0; i < eliteCount; i++) {
        const g = genes[order[i]!]! >>> 0;
        elites[i] = g;
        nextGenes[slot++] = g;
        used.add(g);
    }

    const injected = options.injectedGenes ?? [];
    let immigrantsPlaced = 0;
    for (let i = 0; i < injected.length && immigrantsPlaced < immigrantBudget && slot < n; i++) {
        const g = injected[i]! >>> 0;
        if (!used.has(g)) {
            nextGenes[slot++] = g;
            used.add(g);
            immigrantsPlaced++;
        }
    }
    while (immigrantsPlaced < immigrantBudget && slot < n) {
        const g = randomUint32(rng);
        if (!used.has(g)) {
            nextGenes[slot++] = g;
            used.add(g);
            immigrantsPlaced++;
        }
    }

    const tournamentPick = (): number => {
        let bestIdx = Math.floor(rng() * n);
        let bestFit = fitness[bestIdx] ?? -Infinity;
        for (let t = 1; t < k; t++) {
            const idx = Math.floor(rng() * n);
            const fit = fitness[idx] ?? -Infinity;
            if (fit > bestFit) {
                bestFit = fit;
                bestIdx = idx;
            }
        }
        return genes[bestIdx]! >>> 0;
    };

    while (slot < n) {
        const pA = tournamentPick();
        const pB = tournamentPick();
        let child = rng() < crossoverProb ? crossoverGenes(pA, pB, rng) : pA;
        child = mutateGene(child, mutationRate, rng);
        if (used.has(child)) {
            child = mutateGene(child, Math.max(0.22, mutationRate * 2), rng);
        }
        nextGenes[slot++] = child >>> 0;
        used.add(child >>> 0);
    }

    return { nextGenes, elites };
}

export interface DerbyBoutStats {
    readonly offensiveImpulseNs: number;
    readonly knockouts: number;
    readonly panelsSevered: number;
    readonly eliminationOrder: number;
    readonly popSize: number;
    readonly ownPanelsIntactRatio: number;
    readonly ownWheelsFunctionalRatio: number;
    readonly passiveSpinRad: number;
    readonly perimeterCampSeconds: number;
}

export const DERBY_ENGAGEMENT_GATE_NS = 2400;

export function computeDerbyFitness(s: DerbyBoutStats): number {
    const gate = Math.min(1.0, 0.15 + 0.85 * (Math.max(0, s.offensiveImpulseNs) / DERBY_ENGAGEMENT_GATE_NS));
    const rankNorm = s.popSize > 1 ? Math.max(0, Math.min(1, s.eliminationOrder / (s.popSize - 1))) : 1;
    const damageTerm = Math.tanh(Math.max(0, s.offensiveImpulseNs) / 12000);
    const healthTerm =
        0.5 * Math.max(0, Math.min(1, s.ownPanelsIntactRatio)) +
        0.5 * Math.max(0, Math.min(1, s.ownWheelsFunctionalRatio));
    const core =
        35 * Math.max(0, s.knockouts) +
        12 * Math.max(0, s.panelsSevered) +
        18 * damageTerm +
        20 * rankNorm +
        8 * healthTerm;
    const penalty = Math.min(
        25,
        Math.max(0, s.passiveSpinRad) * 0.45 + Math.max(0, s.perimeterCampSeconds) * 1.2,
    );
    return Math.max(0, Math.round((gate * core - penalty) * 100) / 100);
}

export interface GauntletRunStats {
    readonly maxDistM: number;
    readonly peakTimeS: number;
    readonly intactRatio: number;
}

export function computeGauntletFitness(s: GauntletRunStats): number {
    const d = Math.max(0, s.maxDistM);
    const t = Math.max(0.5, s.peakTimeS);
    const avgSpeed = d > 0.5 ? d / t : 0;
    const intact = Math.max(0, Math.min(1, s.intactRatio));
    return Math.round((d + 2.0 * avgSpeed + 5.0 * intact) * 100) / 100;
}

export interface DerbyCarKinematics {
    readonly slot: number;
    readonly alive: boolean;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly vx: number;
    readonly vz: number;
    readonly fwdX: number;
    readonly fwdZ: number;
    readonly upY: number;
    readonly hasBoosters: boolean;
}

export interface DerbyAutopilotMemory {
    reverseTimer: number;
    stuckTimer: number;
    boostCooldown: number;
    targetSlot: number;
    retargetTimer: number;
}

export function createDerbyAutopilotMemory(): DerbyAutopilotMemory {
    return {
        reverseTimer: 0,
        stuckTimer: 0,
        boostCooldown: 0,
        targetSlot: -1,
        retargetTimer: 0,
    };
}

export interface AutopilotDriveCmd {
    forward: boolean;
    backward: boolean;
    steerLeft: boolean;
    steerRight: boolean;
    brake: boolean;
    boost: boolean;
}

export function stepDerbyAutopilot(
    self: DerbyCarKinematics,
    rivals: readonly DerbyCarKinematics[],
    arenaRadius: number,
    dt: number,
    mem: DerbyAutopilotMemory,
    out?: AutopilotDriveCmd,
): AutopilotDriveCmd {
    const cmd: AutopilotDriveCmd = out ?? {
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake: false,
        boost: false,
    };
    cmd.forward = false;
    cmd.backward = false;
    cmd.steerLeft = false;
    cmd.steerRight = false;
    cmd.brake = false;
    cmd.boost = false;

    if (!self.alive) return cmd;

    mem.boostCooldown = Math.max(0, mem.boostCooldown - dt);
    mem.retargetTimer = Math.max(0, mem.retargetTimer - dt);

    const speedXZ = Math.hypot(self.vx, self.vz);
    const distFromCenter = Math.hypot(self.x, self.z);

    if (mem.reverseTimer > 0) {
        mem.reverseTimer = Math.max(0, mem.reverseTimer - dt);
        cmd.backward = true;
        const toCenterCross = self.fwdX * -self.z - self.fwdZ * -self.x;
        cmd.steerLeft = toCenterCross < 0;
        cmd.steerRight = toCenterCross >= 0;
        return cmd;
    }

    if (speedXZ < 1.1) {
        mem.stuckTimer += dt;
        if (mem.stuckTimer > 1.35) {
            mem.stuckTimer = 0;
            mem.reverseTimer = 0.85;
            cmd.backward = true;
            return cmd;
        }
    } else {
        mem.stuckTimer = Math.max(0, mem.stuckTimer - dt * 2);
    }

    const radialVel = distFromCenter > 1e-3 ? (self.x * self.vx + self.z * self.vz) / distFromCenter : 0;
    if (distFromCenter > arenaRadius * 0.82 || (distFromCenter > arenaRadius * 0.68 && radialVel > 6.5)) {
        const aimX = -self.x;
        const aimZ = -self.z;
        const len = Math.hypot(aimX, aimZ) || 1;
        const nx = aimX / len;
        const nz = aimZ / len;
        const dot = self.fwdX * nx + self.fwdZ * nz;
        const cross = self.fwdX * nz - self.fwdZ * nx;
        if (dot < -0.25 && radialVel > 2.0) {
            cmd.backward = true;
            cmd.brake = radialVel > 5.0;
        } else {
            cmd.forward = true;
            cmd.steerLeft = cross < -0.06;
            cmd.steerRight = cross > 0.06;
        }
        return cmd;
    }

    let target: DerbyCarKinematics | null = null;
    if (mem.targetSlot >= 0 && mem.retargetTimer > 0) {
        const existing = rivals.find((r) => r.slot === mem.targetSlot && r.alive && r.slot !== self.slot);
        if (existing && Math.hypot(existing.x, existing.z) < arenaRadius * 0.92) {
            target = existing;
        }
    }
    if (!target) {
        let bestScore = -Infinity;
        for (let i = 0; i < rivals.length; i++) {
            const r = rivals[i]!;
            if (!r.alive || r.slot === self.slot) continue;
            const rCenter = Math.hypot(r.x, r.z);
            if (rCenter > arenaRadius * 0.98) continue;
            const dx = r.x - self.x;
            const dz = r.z - self.z;
            const d = Math.hypot(dx, dz);
            if (d < 0.5) continue;
            const dirX = dx / d;
            const dirZ = dz / d;
            const broadside = 1 - Math.abs(r.fwdX * dirX + r.fwdZ * dirZ);
            const align = self.fwdX * dirX + self.fwdZ * dirZ;
            const score = -d * 0.55 + broadside * 9.0 + align * 6.0;
            if (score > bestScore) {
                bestScore = score;
                target = r;
            }
        }
        if (target) {
            mem.targetSlot = target.slot;
            mem.retargetTimer = 1.4;
        }
    }

    let aimX = -self.x;
    let aimZ = -self.z;
    let distToTarget = Math.hypot(aimX, aimZ);

    if (target) {
        const rawDist = Math.hypot(target.x - self.x, target.z - self.z);
        const leadT = Math.min(0.55, rawDist / Math.max(8, speedXZ + 6));
        let predX = target.x + target.vx * leadT;
        let predZ = target.z + target.vz * leadT;
        const predR = Math.hypot(predX, predZ);
        if (predR > arenaRadius * 0.78) {
            const clampScale = (arenaRadius * 0.78) / predR;
            predX *= clampScale;
            predZ *= clampScale;
        }
        aimX = predX - self.x;
        aimZ = predZ - self.z;
        distToTarget = Math.hypot(aimX, aimZ);
    }

    const inv = 1 / Math.max(1e-4, distToTarget);
    const nx = aimX * inv;
    const nz = aimZ * inv;
    const dot = self.fwdX * nx + self.fwdZ * nz;
    const cross = self.fwdX * nz - self.fwdZ * nx;

    cmd.forward = true;
    cmd.steerLeft = cross < -0.07;
    cmd.steerRight = cross > 0.07;

    if (dot < 0.25 && speedXZ > 9.5) {
        cmd.brake = true;
    }

    if (
        self.hasBoosters &&
        target &&
        mem.boostCooldown <= 0 &&
        dot > 0.91 &&
        distToTarget > 5.0 &&
        distToTarget < 24.0 &&
        distFromCenter < arenaRadius * 0.62
    ) {
        cmd.boost = true;
        mem.boostCooldown = 2.2;
    }

    return cmd;
}

export interface BoxCarEvolutionEntry {
    readonly slot: number;
    readonly gene: number;
    readonly geneHex: string;
    readonly tuneByte: number;
    readonly fitness: number;
    readonly peakSpeedMps: number;
    readonly distanceM: number;
    readonly stability: number;
}

export interface BoxCarTournamentResult {
    readonly generation: number;
    readonly seed: number;
    readonly championGene: number;
    readonly championHex: string;
    readonly championFitness: number;
    readonly entries: readonly BoxCarEvolutionEntry[];
    readonly nextGenes: Uint32Array;
}

/**
 * Deterministic fixed-step (`dt = 1/60`) BoxCar 3D Evolution longitudinal/cornering tournament runner
 * evaluating each 4-byte gene + 1-byte `CurveLUT` nibble encoding, then breeding the next generation.
 */
export function runBoxCarTournament(
    genes: Uint32Array,
    generation: number,
    seed: number,
    options: BreedOptions & { readonly tuneByte?: number; readonly heatSeconds?: number } = {},
): BoxCarTournamentResult {
    const dt = 1 / 60;
    const steps = Math.max(60, Math.round((options.heatSeconds ?? 14) / dt));
    const n = genes.length;
    const fitness = new Float32Array(n);
    const entries: BoxCarEvolutionEntry[] = [];

    for (let i = 0; i < n; i++) {
        const gene = genes[i]! >>> 0;
        const bp = unpackKolmogorovGene(gene);
        const tuneByte = options.tuneByte ?? (((gene >>> 3) ^ (gene >>> 11) ^ (gene >>> 21)) & 0xff);
        const luts = bakeDriveCurveLuts(tuneByte);

        const massKg = (bp.archetype === "pickup" ? 1180 : 1120) * ((bp.lengthM * bp.widthM) / (4.6 * 1.85));
        const driveBias = bp.drivetrain === "awd" ? 1.18 : bp.drivetrain === "rwd" ? 1.04 : 0.94;
        const aeroArea = Math.max(1.8, bp.widthM * bp.roofY * 0.78);
        const boosterForce = bp.addThrusters ? massKg * 3.1 : 0;

        let dist = 0;
        let vel = 0;
        let peakSpeed = 0;
        let slipPenalty = 0;

        for (let s = 0; s < steps; s++) {
            const rpmNorm = Math.min(0.98, (vel % 18) / 18);
            const torque = evaluateCurveLUT(rpmNorm, luts.torqueLut);
            const slipNorm = Math.min(1, Math.abs(torque * 0.38 - luts.gripFactor * 0.16));
            const traction = Math.max(0.25, evaluateCurveLUT(slipNorm, luts.lngSlipLut) * luts.gripFactor);
            const driveForce = (massKg * 4.4 * torque * driveBias + (s < steps * 0.4 ? boosterForce : 0)) * traction;
            const drag = 0.5 * 1.225 * 0.34 * aeroArea * vel * vel + massKg * 0.015 * 9.81;
            const accel = (driveForce - drag) / massKg;
            vel = Math.max(0, vel + accel * dt);
            dist += vel * dt;
            if (vel > peakSpeed) peakSpeed = vel;
            if (slipNorm > 0.45) slipPenalty += dt * 1.5;
        }

        const cgHeight = bp.rideHeightM + bp.roofY * 0.42;
        const stability = Math.max(
            0.4,
            Math.min(1.25, (bp.widthM * 0.5) / Math.max(0.35, cgHeight) - slipPenalty * 0.03),
        );
        const fit = Math.round(computeGauntletFitness({ maxDistM: dist, peakTimeS: steps * dt, intactRatio: Math.min(1, stability) }) * 100) / 100;
        fitness[i] = fit;
        entries.push({
            slot: i,
            gene,
            geneHex: formatKolmogorovGene(gene),
            tuneByte,
            fitness: fit,
            peakSpeedMps: Math.round(peakSpeed * 100) / 100,
            distanceM: Math.round(dist * 100) / 100,
            stability: Math.round(stability * 1000) / 1000,
        });
    }

    const sorted = [...entries].sort((a, b) => b.fitness - a.fitness);
    const champ = sorted[0]!;
    const { nextGenes } = breedNextGeneration(genes, fitness, (seed ^ Math.imul(generation + 1, 0x9e3779b1)) >>> 0, options);

    return {
        generation,
        seed,
        championGene: champ.gene,
        championHex: champ.geneHex,
        championFitness: champ.fitness,
        entries: sorted,
        nextGenes,
    };
}

/**
 * 10 distinct 1-byte `CurveLUT` Ecctrl tuning curve configurations (`0..255`) for the
 * 10-Identical-Cars Experiment (frozen mesh, colliders, mass, course, and driver inputs).
 */
export const TEN_IDENTICAL_TUNE_BYTES: readonly number[] = Object.freeze([
    0x00, // Balanced street torque + progressive rack + street radial
    0x41, // Diesel low-end grunt + quick rack + gravel rally
    0x82, // High-rev NA screamer + progressive rack + track slick
    0xc2, // Twin-scroll boost plateau + quick rack + track slick
    0x52, // Diesel low-end + endurance rack + track slick
    0x91, // High-rev NA + endurance rack + gravel rally
    0xd3, // Twin-scroll boost + endurance rack + drift compound
    0x22, // Balanced torque + quick rack + track slick
    0x61, // Mid-range rally torque + progressive rack + gravel rally
    0xe2, // Peak boost + quick rack + AWD-biased slick
]);

/**
 * Locks slot 0 to `winnerTuneByte` and generates `count - 1` distinct neighboring 1-byte
 * `CurveLUT` Ecctrl tuning curve perturbations around the winning tune.
 */
export function mutateTuneLineupAroundWinner(
    winnerTuneByte: number,
    seed: number,
    count = 10,
): Uint8Array {
    const n = Math.max(1, Math.trunc(count));
    const out = new Uint8Array(n);
    const champ = winnerTuneByte & 0xff;
    out[0] = champ;
    const seen = new Set<number>([champ]);
    const rng = mulberry32((seed ^ 0x517cc1b7) >>> 0);

    for (let slot = 1; slot < n; slot++) {
        let candidate = champ;
        for (let tries = 0; tries < 32; tries++) {
            const shift = (Math.floor(rng() * 4) * 2) as 0 | 2 | 4 | 6;
            const curCrumb = (candidate >>> shift) & 0x03;
            const delta = rng() < 0.5 ? 1 : 3;
            const nextCrumb = (curCrumb + delta) & 0x03;
            candidate = ((candidate & ~(0x03 << shift)) | (nextCrumb << shift)) & 0xff;
            if (!seen.has(candidate)) break;
        }
        if (seen.has(candidate)) {
            candidate = (champ + slot * 17) & 0xff;
        }
        seen.add(candidate);
        out[slot] = candidate;
    }
    return out;
}
