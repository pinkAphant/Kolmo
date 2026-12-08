import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import CameraControlsImpl from "camera-controls";
import { createWorld } from "koota";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import { TransformTrait, WorldSessionTrait, syncPostStepRigPose } from "../src/index.js";

type PointerControls = CameraControlsImpl & {
    _rotateInternal: (deltaX: number, deltaY: number) => void;
    _isUserControllingRotate: boolean;
    _elementRect: DOMRect;
    _spherical: THREE.Spherical;
    _sphericalEnd: THREE.Spherical;
};

test("FPS pointer rotation is immediate and the rig pins the camera to the eye", () => {
    CameraControlsImpl.install({ THREE });
    const originalDOMRect = globalThis.DOMRect;
    class TestDOMRect {
        constructor(
            public x = 0,
            public y = 0,
            public width = 0,
            public height = 0,
        ) {}
    }
    globalThis.DOMRect = TestDOMRect as unknown as typeof DOMRect;

    const world = createWorld(WorldSessionTrait, TransformTrait);
    let controls: CameraControlsImpl | undefined;
    try {
        const camera = new THREE.PerspectiveCamera(70, 1, 0.04, 4000);
        controls = new CameraControlsImpl(camera);
        controls.smoothTime = 0;
        controls.draggingSmoothTime = 0;
        controls.minDistance = 0.02;
        controls.maxDistance = 0.02;
        controls.dollyTo(0.02, false);

        const pointerControls = controls as PointerControls;
        pointerControls._elementRect = new DOMRect(0, 0, 1280, 720);
        const initialTheta = pointerControls._sphericalEnd.theta;
        const initialPhi = pointerControls._sphericalEnd.phi;
        pointerControls._rotateInternal(24, -12);
        pointerControls._isUserControllingRotate = true;
        assert.equal(pointerControls._isUserControllingRotate, true);
        controls.update(1 / 60);
        assert.ok(Math.abs(pointerControls._spherical.theta - pointerControls._sphericalEnd.theta) < 1e-4);
        assert.ok(Math.abs(pointerControls._spherical.phi - pointerControls._sphericalEnd.phi) < 1e-4);
        assert.notEqual(pointerControls._sphericalEnd.theta, initialTheta);
        assert.notEqual(pointerControls._sphericalEnd.phi, initialPhi);

        const orbitDirection = camera.getWorldDirection(new THREE.Vector3());
        const eye = new THREE.Vector3(4, 2.5, -3);
        assert.ok(camera.position.distanceTo(eye) > 1);
        world.set(WorldSessionTrait, { perspective: "fps" });
        const actorHandle = {
            body: null,
            currPos: eye.clone(),
            upAxis: new THREE.Vector3(0, 1, 0),
            isOnPlatform: false,
        } as unknown as EcctrlHandle;
        syncPostStepRigPose({
            world,
            rapierWorld: null,
            actorHandle,
            cam: controls as EcctrlCameraControlsHandle,
            camera,
            delta: 1 / 60,
            footEyeOffsetY: 0,
            smoothedCamUp: new THREE.Vector3(0, 1, 0),
            cockpitState: { veh: null, prevAzimuth: 0 },
        });

        assert.ok(camera.position.distanceTo(eye) < 1e-12, "orbit offset must be discarded");
        const attachedDirection = camera.getWorldDirection(new THREE.Vector3());
        assert.ok(
            attachedDirection.distanceTo(orbitDirection) < 1e-9,
            `direction changed: before=${orbitDirection.toArray()} after=${attachedDirection.toArray()}`,
        );
    } finally {
        controls?.dispose();
        world.destroy();
        if (originalDOMRect) globalThis.DOMRect = originalDOMRect;
        else Reflect.deleteProperty(globalThis, "DOMRect");
    }
});
