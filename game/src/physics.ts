import * as THREE from 'three';

const RAPIER_PATH = 'https://cdn.skypack.dev/@dimforge/rapier3d-compat@0.17.3';

let RAPIER: any = null;

function getShape(geometry: THREE.BufferGeometry) {
    const parameters = (geometry as any).parameters;

    if (geometry.type === 'RoundedBoxGeometry') {
        const sx = parameters.width !== undefined ? parameters.width / 2 : 0.5;
        const sy = parameters.height !== undefined ? parameters.height / 2 : 0.5;
        const sz = parameters.depth !== undefined ? parameters.depth / 2 : 0.5;
        const radius = parameters.radius !== undefined ? parameters.radius : 0.1;
        return RAPIER.ColliderDesc.roundCuboid(sx - radius, sy - radius, sz - radius, radius);
    } else if (geometry.type === 'BoxGeometry') {
        const sx = parameters.width !== undefined ? parameters.width / 2 : 0.5;
        const sy = parameters.height !== undefined ? parameters.height / 2 : 0.5;
        const sz = parameters.depth !== undefined ? parameters.depth / 2 : 0.5;
        return RAPIER.ColliderDesc.cuboid(sx, sy, sz);
    } else if (geometry.type === 'SphereGeometry' || geometry.type === 'IcosahedronGeometry') {
        const radius = parameters.radius !== undefined ? parameters.radius : 1;
        return RAPIER.ColliderDesc.ball(radius);
    } else if (geometry.type === 'CylinderGeometry') {
        const radius = parameters.radiusBottom !== undefined ? parameters.radiusBottom : 0.5;
        const length = parameters.height !== undefined ? parameters.height : 0.5;
        return RAPIER.ColliderDesc.cylinder(length / 2, radius);
    } else if (geometry.type === 'CapsuleGeometry') {
        const radius = parameters.radius !== undefined ? parameters.radius : 0.5;
        const length = parameters.height !== undefined ? parameters.height : 0.5;
        return RAPIER.ColliderDesc.capsule(length / 2, radius);
    } else if (geometry.type === 'BufferGeometry') {
        const vertices = [];
        const vertex = new THREE.Vector3();
        const position = geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) {
            vertex.fromBufferAttribute(position, i);
            vertices.push(vertex.x, vertex.y, vertex.z);
        }
        const indices = geometry.getIndex() === null
            ? Uint32Array.from(Array(Math.floor(vertices.length / 3)).keys())
            : geometry.getIndex()!.array;
        return RAPIER.ColliderDesc.trimesh(vertices, indices as any);
    }
    return null;
}

async function RapierPhysics() {
    if (RAPIER === null) {
        RAPIER = await import(`${RAPIER_PATH}`);
        await RAPIER.init();
    }

    const gravity = new THREE.Vector3(0.0, -9.81, 0.0);
    const world = new RAPIER.World(gravity as any);

    const meshes: THREE.Mesh[] = [];
    const meshMap = new WeakMap();

    const clock = new THREE.Clock();

    function addMesh(mesh: THREE.Mesh, mass = 0, restitution = 0, linearDamping = 0.5, angularDamping = 0.5) {
        const shape = getShape(mesh.geometry);
        if (shape === null) return;

        shape.setMass(mass);
        shape.setRestitution(restitution);

        const desc = mass > 0 ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed();
        desc.setTranslation(mesh.position.x, mesh.position.y, mesh.position.z);
        desc.setRotation(mesh.quaternion);
        desc.setLinearDamping(linearDamping);
        desc.setAngularDamping(angularDamping);

        const body = world.createRigidBody(desc);
        const collider = world.createCollider(shape, body);

        if (!mesh.userData.physics) mesh.userData.physics = {};
        mesh.userData.physics.body = body;
        mesh.userData.physics.collider = collider;

        if (mass > 0) {
            meshes.push(mesh);
            meshMap.set(mesh, { body, collider });
        }
    }

    function removeMesh(mesh: THREE.Mesh) {
        const index = meshes.indexOf(mesh);
        if (index !== -1) {
            meshes.splice(index, 1);
            meshMap.delete(mesh);
        }
        if (!mesh.userData.physics) return;
        const body = mesh.userData.physics.body;
        if (body) {
            world.removeRigidBody(body);
            mesh.userData.physics.body = null;
        }
    }

    function step() {
        world.timestep = Math.min(clock.getDelta(), 0.1);
        world.step();

        for (let i = 0, l = meshes.length; i < l; i++) {
            const mesh = meshes[i];
            const { body } = meshMap.get(mesh);
            if (body && body.isValid()) {
                mesh.position.copy(body.translation());
                mesh.quaternion.copy(body.rotation());
            }
        }
    }

    return {
        RAPIER,
        world,
        step,
        addMesh,
        removeMesh
    };
}

export { RapierPhysics };
