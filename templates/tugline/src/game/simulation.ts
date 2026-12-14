import type { WaveField } from "@pinkaphant/kolmo/water";
import { driveBoat, rotateByQuat, wetGrip, type DrivableBody, type DriveInput, type Quat, type Vec3 } from "./boat-control.js";
import { ARENA, BOAT, CRATE, LINE } from "./constants.js";
import { boundaryAcceleration, cratesOnLine, isLost, mulberry32, scatter, upstreamSpawn } from "./logic.js";
import type { Game } from "./store.js";

/** A body the game only reads the position of: a float on the line. */
export interface PointBody {
    translation(): Vec3;
}

/** A crate: read where it is, put it somewhere else. */
export interface CrateBody extends PointBody {
    setTranslation(v: Vec3, wakeUp: boolean): void;
    setRotation(q: Quat, wakeUp: boolean): void;
    setLinvel(v: Vec3, wakeUp: boolean): void;
    setAngvel(v: Vec3, wakeUp: boolean): void;
}

export interface BoatBody extends DrivableBody, PointBody {}

/** The bodies the rules look at. Rapier's `RigidBody` satisfies every one of these. */
export interface Fleet {
    boat: BoatBody;
    floats: readonly PointBody[];
    crates: readonly CrateBody[];
}

const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const IDLE_INPUT: DriveInput = { throttle: 0, steer: 0 };

/**
 * The rules of the round, one step at a time. `beforeStep` is the helm and the arena's edge; `afterStep` looks at where
 * everything ended up: it hauls the crates the line passed over, replaces the ones the current carried out of the
 * arena and counts the clock. It touches bodies only through the small interfaces above, so the tests run it against
 * a real Rapier world with no React.
 */
export class Simulation {
    /** Where the crates start: spread over the arena, away from the boat. */
    readonly initialCrates: ReadonlyArray<{ x: number; z: number }>;

    private readonly rand: () => number;
    private readonly line = new Float64Array((LINE.floats + 1) * 2);
    /** The crates' positions on the water plane as of the last step, (x, z) pairs. */
    readonly crateXZ = new Float64Array(CRATE.count * 2);
    private readonly hits: number[] = [];
    private readonly push = { x: 0, z: 0 };
    private readonly boundaryImpulse: Vec3 = { x: 0, y: 0, z: 0 };
    private readonly respawnPos: Vec3 = { x: 0, y: 0, z: 0 };
    private readonly tow: Vec3 = { x: 0, y: 0, z: 0 };
    private readonly spawn = { x: 0, z: 0 };
    private readonly local: Vec3 = { x: BOAT.tow[0], y: BOAT.tow[1], z: BOAT.tow[2] };

    constructor(
        private readonly game: Game,
        private readonly field: WaveField,
        seed: number,
    ) {
        this.rand = mulberry32(seed);
        this.initialCrates = scatter(this.rand, CRATE.count, 14, ARENA.radius * 0.7, 12);
    }

    /** Where the line is made fast, in the world: the hull's tow point. */
    towPoint(boat: BoatBody, out: Vec3 = this.tow): Vec3 {
        rotateByQuat(boat.rotation(), this.local, false, out);
        const p = boat.translation();
        out.x += p.x;
        out.y += p.y;
        out.z += p.z;
        return out;
    }

    /** Call right before the world steps: the helm and the arena's edge. */
    beforeStep(fleet: Fleet, input: DriveInput, submergedFraction: number, dt: number): void {
        const boat = fleet.boat;
        // the helm only answers during the round
        const asked = this.game.phase === "playing" ? input : IDLE_INPUT;
        driveBoat(boat, asked, wetGrip(submergedFraction), dt);
        const p = boat.translation();
        boundaryAcceleration(p.x, p.z, ARENA.radius, ARENA.push, this.push);
        if (this.push.x !== 0 || this.push.z !== 0) {
            const m = boat.mass();
            this.boundaryImpulse.x = this.push.x * m * dt;
            this.boundaryImpulse.y = 0;
            this.boundaryImpulse.z = this.push.z * m * dt;
            boat.applyImpulse(this.boundaryImpulse, true);
        }
    }

    /** Call right after the world has stepped, with the water time at the end of the step. */
    afterStep(fleet: Fleet, time: number, dt: number): void {
        this.game.tick(dt);
        if (this.game.phase !== "playing") return;

        // the line: the tow point, then every float
        const tow = this.towPoint(fleet.boat);
        this.line[0] = tow.x;
        this.line[1] = tow.z;
        const n = fleet.floats.length;
        for (let i = 0; i < n; i++) {
            const p = fleet.floats[i]!.translation();
            this.line[(i + 1) * 2] = p.x;
            this.line[(i + 1) * 2 + 1] = p.z;
        }
        for (let c = 0; c < fleet.crates.length; c++) this.readCrate(fleet, c);

        const hauled = cratesOnLine(this.line, n + 1, this.crateXZ, fleet.crates.length, CRATE.catchRadius, this.hits);
        if (hauled > 0) {
            this.game.haul(hauled);
            for (let i = 0; i < hauled; i++) {
                const c = this.hits[i]!;
                this.respawn(fleet.crates[c]!, time);
                this.readCrate(fleet, c);
            }
        }

        let lost = 0;
        for (let c = 0; c < fleet.crates.length; c++) {
            if (isLost(this.crateXZ[c * 2]!, this.crateXZ[c * 2 + 1]!, ARENA.radius)) {
                lost++;
                this.respawn(fleet.crates[c]!, time);
            }
        }
        if (lost > 0) this.game.lose(lost);
    }

    private readCrate(fleet: Fleet, c: number): void {
        const p = fleet.crates[c]!.translation();
        this.crateXZ[c * 2] = p.x;
        this.crateXZ[c * 2 + 1] = p.z;
    }

    /** Puts a crate back in at the upstream edge, afloat and at rest. */
    respawn(crate: CrateBody, time: number): void {
        upstreamSpawn(this.rand, ARENA.radius, ARENA.spawnBand, this.spawn);
        this.respawnPos.x = this.spawn.x;
        this.respawnPos.y = this.field.heightAt(this.spawn.x, this.spawn.z, time);
        this.respawnPos.z = this.spawn.z;
        crate.setTranslation(this.respawnPos, true);
        crate.setRotation(IDENTITY, true);
        crate.setLinvel(ZERO, true);
        crate.setAngvel(ZERO, true);
    }
}
