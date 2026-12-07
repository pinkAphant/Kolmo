import type { BuoyancyController } from "@pinkaphant/kolmo/water";
import type { RapierRigidBody } from "@react-three/rapier";
import type { Object3D } from "three";
import { CRATE, LINE } from "./constants.js";
import type { CrateBody, Fleet, PointBody } from "./simulation.js";

/** A ref the scene's components fill in: react-three-rapier hands the body over through it once the world has made it. */
export interface BodyRef {
    current: RapierRigidBody | null;
}

const makeRefs = (n: number): BodyRef[] => Array.from({ length: n }, () => ({ current: null }));

/**
 * The bodies of one round, by role. The components of the scene put their body in the ref of their slot, and the
 * rules read them back through `fleet()` every step; nothing here is React state.
 */
export class Registry {
    readonly boat: BodyRef = { current: null };
    readonly floats: BodyRef[] = makeRefs(LINE.floats);
    readonly crates: BodyRef[] = makeRefs(CRATE.count);

    /** The boat's buoyancy controller: the helm reads how much of the hull is in the water from it. */
    boatController: BuoyancyController | null = null;
    /** An object that rides the boat's interpolated pose, for the camera and the rope. */
    boatObject: Object3D | null = null;
    /** The same for every float of the line. */
    readonly floatObjects: Array<Object3D | null> = new Array<Object3D | null>(LINE.floats).fill(null);

    private readonly view: { boat: RapierRigidBody | null; floats: PointBody[]; crates: CrateBody[] } = {
        boat: null,
        floats: new Array<PointBody>(LINE.floats),
        crates: new Array<CrateBody>(CRATE.count),
    };

    /** Every body of the round, or null while some of them have not been made yet. Allocation-free. */
    fleet(): Fleet | null {
        const boat = this.boat.current;
        if (boat === null) return null;
        for (let i = 0; i < this.floats.length; i++) {
            const b = this.floats[i]!.current;
            if (b === null) return null;
            this.view.floats[i] = b;
        }
        for (let i = 0; i < this.crates.length; i++) {
            const b = this.crates[i]!.current;
            if (b === null) return null;
            this.view.crates[i] = b;
        }
        this.view.boat = boat;
        return this.view as Fleet;
    }
}
