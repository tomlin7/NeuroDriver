import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RapierPhysics } from './physics';
import { RapierHelper } from 'three/addons/helpers/RapierHelper.js';
import Stats from 'three/addons/libs/stats.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

let camera: THREE.PerspectiveCamera, scene: THREE.Scene, renderer: THREE.WebGLRenderer, stats: any;
let physics: any, physicsHelper: any, controls: OrbitControls;
let car: any, chassis: any, wheels: THREE.Object3D[], movement: any, vehicleController: any;
let proxyBox: THREE.Mesh, wheelRotations: number[] = [0, 0, 0, 0];
let viewMode: 'third' | 'first' = 'third';
let lookYaw = 0, lookPitch = 0, steeringWheel: THREE.Object3D | null = null;
let lastCarPosition = new THREE.Vector3();

// Infinite World & Traffic State
class WorldChunk {
    index: number;
    zOffset: number;
    meshes: THREE.Object3D[] = [];
    physicsBody: any;

    constructor(index: number, scene: THREE.Scene, physics: any) {
        this.index = index;
        const length = 100;
        this.zOffset = index * length;

        // Ground Mesh (Visual)
        const geometry = new THREE.BoxGeometry(100, 0.5, length);
        const material = new THREE.MeshStandardMaterial({ color: 0xFFFFFF });
        const ground = new THREE.Mesh(geometry, material);
        ground.receiveShadow = true;
        ground.position.set(0, -0.25, this.zOffset);
        scene.add(ground);
        this.meshes.push(ground);

        // Grid Texture (Standard Three.js helper texture)
        new THREE.TextureLoader().load('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/textures/grid.png', (texture) => {
            texture.wrapS = THREE.RepeatWrapping;
            texture.wrapT = THREE.RepeatWrapping;
            texture.repeat.set(80, 80);
            ground.material.map = texture;
            ground.material.needsUpdate = true;
        });

        // Road Surfacing (Asphalt)
        const roadWidth = 24;
        const asphaltGeo = new THREE.PlaneGeometry(roadWidth, length);
        const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a });
        const asphalt = new THREE.Mesh(asphaltGeo, asphaltMat);
        asphalt.rotation.x = -Math.PI / 2;
        asphalt.position.set(0, 0.01, this.zOffset);
        asphalt.receiveShadow = true;
        scene.add(asphalt);
        this.meshes.push(asphalt);

        // Lane Markings
        const createLine = (w: number, l: number, x: number, relativeZ: number, color: number = 0xffffff) => {
            const geo = new THREE.PlaneGeometry(w, l);
            const mat = new THREE.MeshStandardMaterial({ color });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.rotation.x = -Math.PI / 2;
            mesh.position.set(x, 0.02, this.zOffset + relativeZ);
            scene.add(mesh);
            this.meshes.push(mesh);
        };

        // Dashed Marking Loop
        for (let i = -50; i < 50; i += 10) {
            createLine(0.2, 5, 0, i + 5);      // Center Line
            createLine(0.1, 4, -4, i + 5, 0x888888); // Left lane separator
            createLine(0.1, 4, 4, i + 5, 0x888888);  // Right lane separator
        }

        // Side Solid Lines
        createLine(0.3, length, -8, 0); // Outer Left marker
        createLine(0.3, length, 8, 0);  // Outer Right marker

        // Physics Ground
        const physicsMesh = new THREE.Mesh(new THREE.BoxGeometry(100, 0.5, length));
        physicsMesh.position.set(0, -0.25, this.zOffset);
        physicsMesh.visible = false;
        scene.add(physicsMesh);
        physics.addMesh(physicsMesh, 0); // mass 0 for static
        this.physicsBody = physicsMesh.userData.physics.body;
        this.meshes.push(physicsMesh);
    }

    dispose(scene: THREE.Scene, physics: any) {
        this.meshes.forEach(m => {
            scene.remove(m);
            if ((m as any).geometry) (m as any).geometry.dispose();
            if ((m as any).material) {
                if (Array.isArray((m as any).material)) {
                    (m as any).material.forEach((mat: any) => mat.dispose());
                } else {
                    (m as any).material.dispose();
                }
            }
        });
        if (this.physicsBody) {
            try {
                physics.world.removeRigidBody(this.physicsBody);
            } catch (e) {
                console.warn("Chunk physics body already gone or invalid");
            }
            this.physicsBody = null;
        }
    }
}

class WorldManager {
    chunks: Map<number, WorldChunk> = new Map();
    chunkLength = 100;

    update(playerZ: number, scene: THREE.Scene, physics: any) {
        const currentChunkIdx = Math.round(playerZ / this.chunkLength);

        // Ensure 10 chunks ahead (negative Z) and 2 behind (positive Z)
        for (let i = currentChunkIdx - 10; i <= currentChunkIdx + 2; i++) {
            if (!this.chunks.has(i)) {
                this.chunks.set(i, new WorldChunk(i, scene, physics));
            }
        }

        // Cleanup distant chunks
        for (const [idx, chunk] of this.chunks) {
            // Aggressive Destruction: If it's more than 4 chunks behind (400m), kill it.
            // We keep a bit more forward (10 chunks) but cull behind quickly.
            const dist = idx - currentChunkIdx;
            if (dist > 4 || dist < -15) {
                chunk.dispose(scene, physics);
                this.chunks.delete(idx);
            }
        }
    }
}

const worldManager = new WorldManager();

const AI_WHEEL_GEO = new THREE.CylinderGeometry(0.4, 0.4, 0.4, 16);
AI_WHEEL_GEO.rotateZ(Math.PI * 0.5);
const AI_WHEEL_MAT = new THREE.MeshStandardMaterial({ color: 0x333333 });

class AIVehicle {
    mesh: THREE.Mesh;
    physicsBody: any;
    vehicleController: any;
    targetSpeed: number;
    laneX: number;
    directionZ: number;
    laneIndex: number;
    isChangingLane: boolean = false;
    laneChangeCooldown: number = 0;
    wheelMeshes: THREE.Object3D[] = [];
    wheelRotations: number[] = [0, 0, 0, 0];
    spinOutTimer: number = 0;

    constructor(zOffset: number, lane: number, scene: THREE.Scene, physics: any) {
        const lanePositions = [-6, -2, 2, 6];
        this.laneIndex = lane;
        this.laneX = lanePositions[lane];
        this.directionZ = lane < 2 ? 1 : -1;
        // Diverse speeds: 15 (slow truck/car) to 40 (fast executive/speeder)
        this.targetSpeed = 15 + Math.random() * 25;

        // 1. Create chassis mesh
        const chassisGeo = new THREE.BoxGeometry(2, 0.6, 4);
        const material = new THREE.MeshStandardMaterial({ color: 0xffa500 });
        this.mesh = new THREE.Mesh(chassisGeo, material);
        this.mesh.castShadow = true;
        this.mesh.position.set(this.laneX, 0.5, zOffset);
        scene.add(this.mesh);

        // 2. Physics RigidBody
        physics.addMesh(this.mesh, 1500);
        this.physicsBody = this.mesh.userData.physics.body;
        this.physicsBody.setAngularDamping(8.0); // Heavy damping to prevent spinning
        this.physicsBody.setLinearDamping(0.5);
        if (this.directionZ > 0) this.mesh.rotation.y = Math.PI;

        // 3. Vehicle Controller (Suspension)
        this.vehicleController = physics.world.createVehicleController(this.physicsBody);

        const wheelRadius = 0.4;
        const suspensionRestLength = 0.3;
        const wheelDirection = { x: 0, y: -1, z: 0 };
        const wheelAxle = { x: -1, y: 0, z: 0 };

        const wheelPositions = [
            { x: -0.9, y: 0.0, z: -1.3 }, { x: 0.9, y: 0.0, z: -1.3 },
            { x: -0.9, y: 0.0, z: 1.3 }, { x: 0.9, y: 0.0, z: 1.3 }
        ];

        wheelPositions.forEach((pos, index) => {
            this.vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
            this.vehicleController.setWheelSuspensionStiffness(index, 30.0);
            this.vehicleController.setWheelFrictionSlip(index, 1000.0);

            const wheelAnchor = new THREE.Object3D();
            wheelAnchor.position.copy(pos);
            this.mesh.add(wheelAnchor);
            this.wheelMeshes.push(wheelAnchor);

            const mesh = new THREE.Mesh(AI_WHEEL_GEO, AI_WHEEL_MAT);
            mesh.castShadow = true;
            wheelAnchor.add(mesh);
        });
    }

    update(playerZ: number, playerPos: THREE.Vector3, playerSpeed: number, allVehicles: AIVehicle[]) {
        if (!this.physicsBody) return;

        const pos = this.physicsBody.translation();
        this.laneChangeCooldown -= 1 / 60;

        // Sensing
        const lanePositions = [-6, -2, 2, 6];
        let currentTargetSpeed = this.targetSpeed;
        let blocked = false;
        const scanAhead = 40;

        for (const other of allVehicles) {
            if (other === this) continue;
            const otherPos = other.physicsBody.translation();
            const sameLane = Math.abs(otherPos.x - this.laneX) < 1.0;
            const isAhead = (this.directionZ < 0) ? (otherPos.z < pos.z) : (otherPos.z > pos.z);
            const dist = Math.abs(otherPos.z - pos.z);

            if (sameLane && isAhead && dist < scanAhead) {
                blocked = true;
                let leaderSpeed = other.targetSpeed;
                // Reactive Braking: If gap < 20m, slow down more to restore it
                if (dist < 20) leaderSpeed -= (20 - dist) * 0.8;
                currentTargetSpeed = Math.min(currentTargetSpeed, leaderSpeed);
            }
        }

        const playerInLane = Math.abs(playerPos.x - this.laneX) < 1.5;
        const playerIsAhead = (this.directionZ < 0) ? (playerPos.z < pos.z) : (playerPos.z > pos.z);
        const playerDist = Math.abs(playerPos.z - pos.z);
        if (playerInLane && playerIsAhead && playerDist < scanAhead) {
            blocked = true;
            let pSpeed = Math.abs(playerSpeed);
            if (playerDist < 20) pSpeed -= (20 - playerDist) * 0.8;
            currentTargetSpeed = Math.min(currentTargetSpeed, pSpeed);
        }

        // Decision
        if (blocked && !this.isChangingLane && this.laneChangeCooldown <= 0) {
            const targetLane = (this.laneIndex % 2 === 0) ? this.laneIndex + 1 : this.laneIndex - 1;
            const targetX = lanePositions[targetLane];

            let targetLaneClear = true;
            for (const other of allVehicles) {
                if (other === this) continue;
                const otherPos = other.physicsBody.translation();
                const inTargetLane = Math.abs(otherPos.x - targetX) < 1.0;
                if (!inTargetLane) continue;

                const dist = Math.abs(otherPos.z - pos.z);
                const isBehind = (this.directionZ < 0) ? (otherPos.z > pos.z) : (otherPos.z < pos.z);

                if (dist < 15) {
                    targetLaneClear = false;
                    break;
                }
                if (isBehind && dist < 50) {
                    const relativeSpeed = this.targetSpeed - other.targetSpeed;
                    if (relativeSpeed < -5) {
                        targetLaneClear = false;
                        break;
                    }
                }
            }

            const playerInTarget = Math.abs(playerPos.x - targetX) < 1.5;
            if (playerInTarget) {
                const playerDist = Math.abs(playerPos.z - pos.z);
                const playerIsBehind = (this.directionZ < 0) ? (playerPos.z > pos.z) : (playerPos.z < pos.z);
                if (playerDist < 15) targetLaneClear = false;
                if (playerIsBehind && playerDist < 60) {
                    const relSpeed = this.targetSpeed - Math.abs(playerSpeed);
                    if (relSpeed < -8) targetLaneClear = false;
                }
            }

            if (targetLaneClear) {
                this.laneIndex = targetLane;
                this.laneX = targetX;
                this.isChangingLane = true;
                this.laneChangeCooldown = 5;
            }
        }

        // Physics Control (using Vehicle Controller)
        const curVel = this.physicsBody.linvel();
        const curSpeed = Math.abs(curVel.z);
        const speedDiff = currentTargetSpeed - curSpeed;

        // Simple Cruise Control
        if (speedDiff > 1) {
            this.vehicleController.setWheelEngineForce(2, 2000);
            this.vehicleController.setWheelEngineForce(3, 2000);
            this.vehicleController.setWheelBrake(2, 0);
            this.vehicleController.setWheelBrake(3, 0);
        } else if (speedDiff < -1) {
            this.vehicleController.setWheelEngineForce(2, 0);
            this.vehicleController.setWheelEngineForce(3, 0);
            this.vehicleController.setWheelBrake(2, 800);
            this.vehicleController.setWheelBrake(3, 800);
        } else {
            this.vehicleController.setWheelEngineForce(2, 0);
            this.vehicleController.setWheelEngineForce(3, 0);
            this.vehicleController.setWheelBrake(2, 100);
            this.vehicleController.setWheelBrake(3, 100);
        }

        // Autonomous Look-Ahead Steering (Pure Pursuit)
        // 1. Calculate look-ahead distance (longer at higher speeds)
        const lookAheadDist = Math.max(15, curSpeed * 0.8);

        // 2. Define the target point on the lane centerline ahead of the car
        const targetPos = new THREE.Vector3(
            this.laneX,
            pos.y,
            pos.z + this.directionZ * lookAheadDist
        );

        // 3. Transform target to local space
        const invQuaternion = this.mesh.quaternion.clone().invert();
        const localTarget = targetPos.clone().sub(new THREE.Vector3(pos.x, pos.y, pos.z)).applyQuaternion(invQuaternion);

        // 4. Calculate required steering angle using Pure Pursuit geometry
        // curvature = 2 * localX / (dist^2)
        const L2 = lookAheadDist * lookAheadDist;
        const curvature = (2.0 * localTarget.x) / L2;

        // Steering angle approx = curvature * wheelbase (2.6m for our car)
        const wheelbase = 2.6;
        let steering = curvature * wheelbase;

        // 5. Speed-Aware Clamping
        const baseSteerLimit = 0.45;
        const dynamicSteerLimit = baseSteerLimit * Math.max(0.1, 1.0 - (curSpeed / 80));
        steering = Math.max(-dynamicSteerLimit, Math.min(dynamicSteerLimit, steering));

        // Pure Pursuit calculates local steering; no directionZ multiplier needed here
        this.vehicleController.setWheelSteering(0, steering);
        this.vehicleController.setWheelSteering(1, steering);

        // Heading Awareness & Recovery
        const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.mesh.quaternion);
        const worldForward = new THREE.Vector3(0, 0, this.directionZ);
        const headingDot = forward.dot(worldForward);

        // Spin-Out Check (Pruning logic)
        const spinThreshold = this.isChangingLane ? 0.05 : 0.4;

        if (headingDot < spinThreshold) {
            this.spinOutTimer += 1 / 60;
            this.vehicleController.setWheelEngineForce(2, 0);
            this.vehicleController.setWheelEngineForce(3, 0);
            this.vehicleController.setWheelBrake(2, 1000);
            this.vehicleController.setWheelBrake(3, 1000);
        } else {
            this.spinOutTimer = 0;
        }

        const dx = this.laneX - pos.x;
        if (this.isChangingLane && Math.abs(dx) < 0.2) {
            this.isChangingLane = false;
        }

        // Visual Wheel Update (Suspension & Rotation)
        const up = new THREE.Vector3(0, 1, 0);
        const axle = new THREE.Vector3(-1, 0, 0);
        const wheelSteeringQuat = new THREE.Quaternion();
        const wheelRotationQuat = new THREE.Quaternion();
        const dt = 1 / 60;
        const rotationIncrement = -(curSpeed / 0.4) * dt;

        this.wheelMeshes.forEach((wheel, index) => {
            const rawConnection = this.vehicleController.wheelChassisConnectionPointCs(index);
            const connection = rawConnection?.y || 0;
            const suspension = this.vehicleController.wheelSuspensionLength(index) || 0;
            const steeringVal = this.vehicleController.wheelSteering(index) || 0;

            this.wheelRotations[index] += rotationIncrement;
            wheel.position.y = connection - suspension;
            wheelSteeringQuat.setFromAxisAngle(up, steeringVal);
            wheelRotationQuat.setFromAxisAngle(axle, this.wheelRotations[index]);
            wheel.quaternion.multiplyQuaternions(wheelSteeringQuat, wheelRotationQuat);
        });

        const distZ = pos.z - playerZ;
        this.mesh.visible = distZ < 350 && distZ > -950;
        this.mesh.position.copy(pos);
        this.mesh.quaternion.copy(this.physicsBody.rotation());

        // CRITICAL: Update the vehicle controller physics
        if (this.vehicleController) {
            this.vehicleController.updateVehicle(1 / 60);
        }
    }

    dispose(scene: THREE.Scene, physics: any) {
        // 1. Remove vehicle controller FIRST
        if (this.vehicleController) {
            physics.world.removeVehicleController(this.vehicleController);
            this.vehicleController = null;
        }

        // 2. Remove mesh and its rigid body through physics helper
        physics.removeMesh(this.mesh);
        scene.remove(this.mesh);

        // 3. Cleanup geometry and material
        if (this.mesh.geometry) this.mesh.geometry.dispose();
        if (this.mesh.material) {
            if (Array.isArray(this.mesh.material)) {
                this.mesh.material.forEach(m => m.dispose());
            } else {
                this.mesh.material.dispose();
            }
        }
        this.physicsBody = null;
    }
}

class TrafficManager {
    vehicles: AIVehicle[] = [];
    nextSpawnZ = 0;
    spawnTimer = 0;

    update(playerZ: number, scene: THREE.Scene, physics: any) {
        this.spawnTimer += 1 / 60;

        const distTrigger = Math.abs(playerZ - this.nextSpawnZ) > 40;
        const timeTrigger = this.spawnTimer > 2.5; // Spawn every 2.5s if stationary

        if (distTrigger || timeTrigger) {
            this.nextSpawnZ = playerZ;
            this.spawnTimer = 0;

            if (this.vehicles.length < 40) {
                const lane = Math.floor(Math.random() * 4);
                let spawnOffset = (lane < 2) ? -600 : (Math.random() < 0.5 ? -450 : 150);
                const z = playerZ + spawnOffset;
                const isClear = this.vehicles.every(v => Math.abs(v.mesh.position.z - z) > 35);
                if (isClear) {
                    this.vehicles.push(new AIVehicle(z, lane, scene, physics));
                }
            }
        }

        const pSpeed = car ? (chassis.linvel().z) : 0;
        const pPos = car ? car.position : new THREE.Vector3();
        for (let i = this.vehicles.length - 1; i >= 0; i--) {
            const v = this.vehicles[i];
            v.update(playerZ, pPos, pSpeed, this.vehicles);
            const distZ = v.mesh.position.z - playerZ;
            const isSpunOut = v.spinOutTimer > 2.0;

            if (distZ > 400 || distZ < -1000 || isSpunOut) {
                if (isSpunOut) console.log("AI Spun out! Removing...");
                v.dispose(scene, physics);
                this.vehicles.splice(i, 1);
            }
        }
    }
}

const trafficManager = new TrafficManager();

init();

async function init() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbfd1e5);

    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);
    camera.position.set(0, 4, 10);

    const ambient = new THREE.HemisphereLight(0x555555, 0xFFFFFF, 1.0);
    scene.add(ambient);

    const light = new THREE.DirectionalLight(0xffffff, 4);
    light.position.set(0, 12.5, 12.5);
    light.castShadow = true;
    light.shadow.radius = 3;
    light.shadow.mapSize.width = 2048;
    light.shadow.mapSize.height = 2048;

    const size = 40;
    light.shadow.camera.left = -size;
    light.shadow.camera.bottom = -size;
    light.shadow.camera.right = size;
    light.shadow.camera.top = size;
    light.shadow.camera.near = 1;
    light.shadow.camera.far = 50;
    scene.add(light);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    document.body.appendChild(renderer.domElement);
    renderer.setAnimationLoop(animate);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 2, 0);
    controls.update();

    stats = new Stats();
    document.body.appendChild(stats.dom);

    await initPhysics();
    onWindowResize();

    movement = {
        forward: 0,
        right: 0,
        brake: 0,
        reset: false,
        steeringValue: 0,
        accelerateForce: { value: 0, min: -2000, max: 2000, step: 40 },
        brakeForce: { value: 0, min: 0, max: 100, step: 5 }
    };

    window.addEventListener('keydown', (e) => {
        if (e.key === 'w' || e.key === 'ArrowUp') movement.forward = -1;
        if (e.key === 's' || e.key === 'ArrowDown') movement.forward = 1;
        if (e.key === 'a' || e.key === 'ArrowLeft') movement.right = 1;
        if (e.key === 'd' || e.key === 'ArrowRight') movement.right = -1;
        if (e.key === 'r') movement.reset = true;
        if (e.key === ' ') movement.brake = 1;
        if (e.key === 'v') {
            viewMode = viewMode === 'third' ? 'first' : 'third';
            const statusEl = document.getElementById('view-status');
            if (statusEl) {
                statusEl.innerText = viewMode === 'third' ? 'View: Third Person' : 'View: First Person';
                statusEl.style.color = viewMode === 'third' ? '#ff0000' : '#00ff00';
            }

            if (viewMode === 'third') {
                controls.enabled = true;
                if (car) {
                    const resetOffset = new THREE.Vector3(0, 4, 10);
                    resetOffset.applyQuaternion(car.quaternion);
                    camera.position.copy(car.position).add(resetOffset);
                    controls.update();
                }
            } else {
                controls.enabled = false;
            }
        }
    });

    window.addEventListener('keyup', (e) => {
        if (e.key === 'w' || e.key === 's' || e.key === 'ArrowUp' || e.key === 'ArrowDown') movement.forward = 0;
        if (e.key === 'a' || e.key === 'd' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') movement.right = 0;
        if (e.key === 'r') movement.reset = false;
        if (e.key === ' ') movement.brake = 0;
    });

    window.addEventListener('resize', onWindowResize, false);

    window.addEventListener('mousemove', (e) => {
        if (viewMode === 'first') {
            const sensitivity = 0.002;
            lookYaw -= e.movementX * sensitivity;
            lookPitch -= e.movementY * sensitivity;
            lookPitch = Math.max(-Math.PI / 4, Math.min(Math.PI / 4, lookPitch));
            lookYaw = Math.max(-Math.PI / 1.5, Math.min(Math.PI / 1.5, lookYaw));
        }
    });

    renderer.domElement.addEventListener('click', () => {
        if (viewMode === 'first') {
            renderer.domElement.requestPointerLock();
        }
    });
}

async function initPhysics() {
    physics = await RapierPhysics();
    physicsHelper = new RapierHelper(physics.world);
    scene.add(physicsHelper);
    await createCar();
}

async function createCar() {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);

    const gltf = await loader.loadAsync('models/ferrari/ferrari.glb');
    const ferrariModel = gltf.scene;
    car = new THREE.Group();
    scene.add(car);

    const bodyMaterial = new THREE.MeshPhysicalMaterial({ color: 0xff0000, metalness: 1.0, roughness: 0.5, clearcoat: 1.0, clearcoatRoughness: 0.03 });
    const detailsMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1.0, roughness: 0.5 });
    const glassMaterial = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.25, roughness: 0, transmission: 1.0, transparent: true });

    const steeringParts: THREE.Object3D[] = [];
    ferrariModel.traverse((child: any) => {
        if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            if (child.name.includes('body')) child.material = bodyMaterial;
            if (child.name.includes('rim') || child.name.includes('trim')) child.material = detailsMaterial;
            if (child.name.includes('glass')) child.material = glassMaterial;
            if (child.name.startsWith('steering') && child.name !== 'steering_column') steeringParts.push(child);
        }
    });

    if (steeringParts.length > 0) {
        steeringWheel = new THREE.Group();
        const pivotPart = ferrariModel.getObjectByName('steering_centre') || steeringParts[0];
        ferrariModel.updateMatrixWorld(true);
        pivotPart.getWorldPosition(steeringWheel.position);
        pivotPart.getWorldQuaternion(steeringWheel.quaternion);
        scene.add(steeringWheel);
        steeringParts.forEach(part => steeringWheel!.attach(part));
        ferrariModel.add(steeringWheel);
        ferrariModel.worldToLocal(steeringWheel.position);
    }

    ferrariModel.position.y = -0.52;
    car.add(ferrariModel);
    new THREE.TextureLoader().load('models/ferrari/ferrari_ao.png', (shadow) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4), new THREE.MeshBasicMaterial({ map: shadow, blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, premultipliedAlpha: true }));
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.01;
        mesh.renderOrder = 2;
        ferrariModel.add(mesh);
    });

    proxyBox = new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 4.2));
    proxyBox.position.set(10, 0.5, 0);
    proxyBox.visible = false;
    scene.add(proxyBox);

    physics.addMesh(proxyBox, 1500, 0.5);
    chassis = proxyBox.userData.physics.body;
    vehicleController = physics.world.createVehicleController(chassis);
    lastCarPosition.set(10, 0.5, 0);

    wheels = [];
    addWheel(0, { x: -0.9, y: 0.0, z: -1.15 });
    addWheel(1, { x: 0.9, y: 0.0, z: -1.15 });
    addWheel(2, { x: -0.9, y: 0.0, z: 1.50 });
    addWheel(3, { x: 0.9, y: 0.0, z: 1.50 });
}

function addWheel(index: number, pos: any) {
    const wheelRadius = 0.4;
    const wheelWidth = 0.4;
    const suspensionRestLength = 0.3;
    const wheelDirection = { x: 0, y: -1, z: 0 };
    const wheelAxle = { x: -1, y: 0, z: 0 };

    vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
    vehicleController.setWheelSuspensionStiffness(index, 30.0);
    vehicleController.setWheelFrictionSlip(index, 1000.0);
    vehicleController.setWheelSteering(index, pos.z < 0);

    const wheel = new THREE.Object3D();
    wheel.position.copy(pos);
    wheels.push(wheel);
    car.add(wheel);

    const wheelNames = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];
    const actualWheel = car.getObjectByName(wheelNames[index]);
    if (actualWheel) {
        wheel.add(actualWheel);
        actualWheel.position.set(0, 0, 0);
    } else {
        const geometry = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
        geometry.rotateZ(Math.PI * 0.5);
        const material = new THREE.MeshStandardMaterial({ color: 0x000000 });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true;
        wheel.add(mesh);
    }
}

function updateWheels() {
    if (vehicleController === undefined || !chassis || !chassis.isValid()) return;
    const wheelSteeringQuat = new THREE.Quaternion();
    const wheelRotationQuat = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const axle = new THREE.Vector3(-1, 0, 0);

    const linvel = chassis.linvel();
    const velocity = new THREE.Vector3(linvel.x, linvel.y, linvel.z);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    const speed = velocity.dot(forward);

    const wheelRadius = 0.4;
    const dt = 1 / 60;
    const rotationIncrement = -(speed / wheelRadius) * dt;

    wheels.forEach((wheel, index) => {
        const rawConnection = vehicleController.wheelChassisConnectionPointCs(index);
        const connection = rawConnection?.y || 0;
        const suspension = vehicleController.wheelSuspensionLength(index) || 0;
        const steering = vehicleController.wheelSteering(index) || 0;

        wheelRotations[index] += rotationIncrement;
        wheel.position.y = connection - suspension;
        wheelSteeringQuat.setFromAxisAngle(up, steering);
        wheelRotationQuat.setFromAxisAngle(axle, wheelRotations[index]);
        wheel.quaternion.multiplyQuaternions(wheelSteeringQuat, wheelRotationQuat);
    });

    if (steeringWheel) {
        const steering = vehicleController.wheelSteering(0) || 0;
        steeringWheel.rotation.y = -steering * 3;
    }
}

function updateCarControl() {
    if (!chassis || !chassis.isValid()) return;
    if (movement.reset) {
        chassis.setTranslation({ x: 10, y: 1, z: 0 }, true);
        chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
        chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
        movement.accelerateForce.value = 0;
        movement.brakeForce.value = 0;
        return;
    }

    let accelerateForce = 0;
    if (movement.forward < 0) accelerateForce = Math.max(movement.accelerateForce.min, movement.accelerateForce.value - movement.accelerateForce.step);
    else if (movement.forward > 0) accelerateForce = Math.min(movement.accelerateForce.max, movement.accelerateForce.value + movement.accelerateForce.step);
    else if (chassis.isSleeping()) chassis.wakeUp();
    movement.accelerateForce.value = accelerateForce;

    let brakeForce = 0;
    if (movement.brake > 0) brakeForce = Math.min(movement.brakeForce.max, movement.brakeForce.value + movement.brakeForce.step);
    movement.brakeForce.value = brakeForce;

    const engineForce = accelerateForce;
    for (let i = 0; i < 4; i++) vehicleController.setWheelEngineForce(i, engineForce);

    const linvel = chassis.linvel();
    const speed = Math.sqrt(linvel.x * linvel.x + linvel.y * linvel.y + linvel.z * linvel.z);

    const steerTarget = movement.right;
    const steerRate = 1.5;
    const dt = 1 / 60;

    if (steerTarget !== 0) movement.steeringValue += steerTarget * steerRate * dt;
    else {
        if (movement.steeringValue > 0) movement.steeringValue = Math.max(0, movement.steeringValue - steerRate * 1.5 * dt);
        else if (movement.steeringValue < 0) movement.steeringValue = Math.min(0, movement.steeringValue + steerRate * 1.5 * dt);
    }
    movement.steeringValue = Math.max(-1, Math.min(1, movement.steeringValue));

    const baseSteerAngle = Math.PI / 4;
    const dynamicSteerAngle = baseSteerAngle * Math.max(0.15, 1.0 - (speed / 60));
    const steering = dynamicSteerAngle * movement.steeringValue;

    vehicleController.setWheelSteering(0, steering);
    vehicleController.setWheelSteering(1, steering);

    const steerIntensity = Math.abs(steering) / baseSteerAngle;
    const baseMaxSpeed = 70;
    const finalMaxSpeed = baseMaxSpeed * (1.0 - steerIntensity * 0.4);

    if (speed > finalMaxSpeed) {
        const factor = finalMaxSpeed / speed;
        chassis.setLinvel({ x: linvel.x * factor, y: linvel.y * factor, z: linvel.z * factor }, true);
    }

    const wheelBrake = movement.brake * brakeForce;
    for (let i = 0; i < 4; i++) vehicleController.setWheelBrake(i, wheelBrake);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
    if (!physics || !physics.world) return;
    physics.step();

    if (car) {
        worldManager.update(car.position.z, scene, physics);
        trafficManager.update(car.position.z, scene, physics);
    }

    if (vehicleController && chassis && chassis.isValid()) {
        updateCarControl();
        vehicleController.updateVehicle(1 / 60);
    }

    if (chassis && car && proxyBox && chassis.isValid()) {
        car.position.copy(proxyBox.position);
        car.quaternion.copy(proxyBox.quaternion);
    }

    if (vehicleController) updateWheels();

    if (controls && car) {
        if (viewMode === 'third') {
            const delta = new THREE.Vector3().subVectors(car.position, lastCarPosition);
            camera.position.add(delta);
            lastCarPosition.copy(car.position);
            controls.target.copy(car.position);
            controls.update();
        } else {
            const cameraOffset = new THREE.Vector3(-0.35, 0.50, 0.2).applyQuaternion(car.quaternion);
            camera.position.copy(car.position).add(cameraOffset);
            const carQuat = car.quaternion.clone();
            const yawQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), lookYaw);
            const pitchQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), lookPitch);
            camera.quaternion.copy(carQuat).multiply(yawQuat).multiply(pitchQuat);
        }
    }
    if (physicsHelper) physicsHelper.update();
    renderer.render(scene, camera);
    stats.update();
}
