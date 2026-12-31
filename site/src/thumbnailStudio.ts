import * as T from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

function studio() {
    const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
    renderer.setSize(352, 352, false);
    renderer.toneMapping = T.NeutralToneMapping;
    renderer.toneMappingExposure = 0.83;
    const scene = new T.Scene();
    const key = new T.DirectionalLight(0xfff2dc, 2.25);
    key.position.set(4, 7, 4);
    const rim = new T.DirectionalLight(0xd1e7ff, 1.5);
    rim.position.set(-4, 3, -5);
    scene.add(new T.HemisphereLight(0xfffcf4, 0xd5deeb, 1.35), key, rim);
    const room = new RoomEnvironment();
    const pmrem = new T.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(room, 0.04).texture;
    scene.environmentIntensity = 0.55;
    pmrem.dispose();
    room.dispose();
    const camera = new T.OrthographicCamera();
    return { renderer, scene, camera };
}

// Fit the projected vertices themselves. An axis-aligned world box overestimates
// diagonal models and off-center assemblies. Work only on the private clone.
export function frameSubject(subject: T.Object3D, camera: T.OrthographicCamera) {
    subject.updateMatrixWorld(true);
    camera.position.set(0, 0, 0);
    camera.lookAt(-0.82, -0.54, -1);
    camera.updateMatrixWorld();
    const bounds = new T.Box3();
    const point = new T.Vector3(), instance = new T.Matrix4(), matrix = new T.Matrix4();
    subject.traverseVisible(object => {
        const mesh = object as T.Mesh;
        const data = object.userData;
        if (data.colliderOnly || data.khrColliderOnly || data.kolmoColliderOnly || object.type.endsWith("Helper")
            || object instanceof T.Light || object instanceof T.Line || object instanceof T.Points || object instanceof T.Sprite) {
            object.visible = false;
            return;
        }
        if (!mesh.isMesh || !mesh.layers.test(camera.layers)) return;
        const { index, attributes, groups, drawRange } = mesh.geometry;
        const count = index?.count ?? attributes.position?.count ?? 0;
        const materials = mesh.material;
        const ranges = Array.isArray(materials) ? groups : [{ start: 0, count, materialIndex: 0 }];
        const instances = mesh instanceof T.InstancedMesh ? mesh : null;
        for (let i = 0; i < (instances?.count ?? 1); i++) {
            matrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
            if (instances) { instances.getMatrixAt(i, instance); matrix.multiply(instance); }
            for (const range of ranges) {
                const mat = Array.isArray(materials) ? materials[range.materialIndex ?? 0] : materials;
                if (!mat?.visible || !mat.colorWrite || (mat.transparent && mat.opacity === 0)) continue;
                const end = Math.min(count, range.start + range.count, drawRange.start + drawRange.count);
                for (let j = Math.max(range.start, drawRange.start); j < end; j++) {
                    mesh.getVertexPosition(index ? index.getX(j) : j, point);
                    bounds.expandByPoint(point.applyMatrix4(matrix));
                }
            }
        }
    });
    const size = bounds.getSize(point);
    const span = Math.max(size.x, size.y) * 1.13;
    if (bounds.isEmpty() || !Number.isFinite(span + size.z) || span <= 0) throw Error("No visible surface");
    const center = bounds.getCenter(new T.Vector3());
    center.z = bounds.max.z + span;
    camera.position.copy(center.applyMatrix4(camera.matrixWorld));
    camera.left = camera.bottom = -span / 2;
    camera.right = camera.top = span / 2;
    camera.near = span * 0.1;
    camera.far = size.z + 2 * span;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
}

let rig: ReturnType<typeof studio> | undefined;
export function renderThumbnail(source: T.Object3D) {
    const { renderer, scene, camera } = rig ??= studio();
    if (renderer.getContext().isContextLost()) throw Error("Preview context unavailable");
    const subject = clone(source);
    try {
        frameSubject(subject, camera);
        scene.add(subject);
        renderer.render(scene, camera);
        return renderer.domElement.toDataURL("image/webp", 0.91);
    } finally {
        scene.remove(subject);
        renderer.renderLists.dispose();
        // SkeletonUtils owns the new bone textures, but borrows geometry and materials.
        subject.traverse(o => {
            if (o instanceof T.SkinnedMesh) o.skeleton.dispose();
            if (o instanceof T.InstancedMesh) o.dispose();
        });
    }
}
