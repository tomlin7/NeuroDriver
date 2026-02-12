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

class AIVehicle {
    mesh: THREE.Mesh;
    physicsBody: any;
    targetSpeed: number;
    laneX: number;
    directionZ: number;

    constructor(zOffset: number, lane: number, scene: THREE.Scene, physics: any) {
        // Lanes: 0,1 are oncoming (Z+), 2,3 are forward (Z-)
        const lanePositions = [-6, -2, 2, 6];
        this.laneX = lanePositions[lane];
        this.directionZ = lane < 2 ? 1 : -1;
        this.targetSpeed = 10 + Math.random() * 15;

        // Simple AI Box (Orange)
        const geometry = new THREE.BoxGeometry(2, 1.2, 4);
        const material = new THREE.MeshStandardMaterial({ color: 0xffa500 });
        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.castShadow = true;

        this.mesh.position.set(this.laneX, 0.6, zOffset);
        scene.add(this.mesh);

        physics.addMesh(this.mesh, 1500);
        this.physicsBody = this.mesh.userData.physics.body;
        // Face the correct direction
        if (this.directionZ > 0) this.mesh.rotation.y = Math.PI;
    }

    update(playerZ: number) {
        if (!this.physicsBody) return;

        const pos = this.physicsBody.translation();

        // Stable Velocity (Minimal Physics - No Acceleration)
        // Maintain constant lane position and forward/backward velocity
        const targetVelZ = this.directionZ * this.targetSpeed;
        const currentLinvel = this.physicsBody.linvel();

        // Use setLinvel for rock-solid constant movement, but keep X for lane-keeping
        const dx = this.laneX - pos.x;
        this.physicsBody.setLinvel({
            x: dx * 2, // Soft steering back to lane
            y: currentLinvel.y, // Maintain gravity
            z: targetVelZ
        }, true);

        // 3. Visibility Culling
        // Sync with despawn: 400m behind, 1000m ahead
        const distZ = pos.z - playerZ;
        this.mesh.visible = distZ < 350 && distZ > -950;

        // Sync visual
        this.mesh.position.copy(pos);
        this.mesh.quaternion.copy(this.physicsBody.rotation());
    }

    dispose(scene: THREE.Scene, physics: any) {
        scene.remove(this.mesh);
        if (this.mesh.geometry) this.mesh.geometry.dispose();
        if (this.mesh.material) {
            if (Array.isArray(this.mesh.material)) {
                this.mesh.material.forEach(m => m.dispose());
            } else {
                this.mesh.material.dispose();
            }
        }
        if (this.physicsBody) {
            try {
                physics.world.removeRigidBody(this.physicsBody);
            } catch (e) {
                console.warn("AI physics body already gone or invalid");
            }
            this.physicsBody = null;
        }
    }
}

class TrafficManager {
    vehicles: AIVehicle[] = [];
    nextSpawnZ = 0;

    update(playerZ: number, scene: THREE.Scene, physics: any) {
        // Spawn every 40m travelled, instead of a narrow 50m window
        if (Math.abs(playerZ - this.nextSpawnZ) > 40) {
            this.nextSpawnZ = playerZ; // Always update trigger to prevent stall

            if (this.vehicles.length < 40) {
                const lane = Math.floor(Math.random() * 4);

                // Oncoming: Always far ahead
                // Forward: Randomly ahead (to overtake) or behind (to be passed)
                let spawnOffset = 0;
                if (lane < 2) {
                    spawnOffset = -600; // Oncoming far ahead
                } else {
                    spawnOffset = Math.random() < 0.5 ? -450 : 150; // Forward ahead or behind
                }

                const z = playerZ + spawnOffset;

                // Anti-Overlap Check
                const isClear = this.vehicles.every(v => Math.abs(v.mesh.position.z - z) > 35);

                if (isClear) {
                    this.vehicles.push(new AIVehicle(z, lane, scene, physics));
                }
            }
        }

        // Update and Cleanup
        for (let i = this.vehicles.length - 1; i >= 0; i--) {
            const v = this.vehicles[i];
            v.update(playerZ);

            const distZ = v.mesh.position.z - playerZ;
            // Prune if outside active road: 400m behind, 1000m ahead
            if (distZ > 400 || distZ < -1000) {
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

    // World and Traffic will be initialized after physics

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
                // Reset to a good follow distance
                if (car) {
                    const resetOffset = new THREE.Vector3(0, 4, 10); // Standard follow position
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

            // Constrain pitch to look forward/up/down only
            lookPitch = Math.max(-Math.PI / 4, Math.min(Math.PI / 4, lookPitch));
            // Constrain yaw to see mirrors/dashboard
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
    // RapierPhysics handles its own internal setInterval loop for world.step()
    physics = await RapierPhysics();
    physicsHelper = new RapierHelper(physics.world);
    scene.add(physicsHelper);
    // physics.addScene(scene); // We manage ground manually per chunk
    await createCar();
}

async function createCar() {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/'); // Reliable CDN path

    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);

    const gltf = await loader.loadAsync('models/ferrari/ferrari.glb');
    const ferrariModel = gltf.scene;

    // Master wrapper to sync with physics
    car = new THREE.Group();
    scene.add(car);

    // Premium Materials from User Reference
    const bodyMaterial = new THREE.MeshPhysicalMaterial({
        color: 0xff0000, metalness: 1.0, roughness: 0.5, clearcoat: 1.0, clearcoatRoughness: 0.03
    });

    const detailsMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff, metalness: 1.0, roughness: 0.5
    });

    const glassMaterial = new THREE.MeshPhysicalMaterial({
        color: 0xffffff, metalness: 0.25, roughness: 0, transmission: 1.0, transparent: true
    });

    const steeringParts: THREE.Object3D[] = [];
    ferrariModel.traverse((child: any) => {
        if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;

            // Assign materials by name mapping
            if (child.name.includes('body')) child.material = bodyMaterial;
            if (child.name.includes('rim') || child.name.includes('trim')) child.material = detailsMaterial;
            if (child.name.includes('glass')) child.material = glassMaterial;

            if (child.name.startsWith('steering') && child.name !== 'steering_column') {
                steeringParts.push(child);
            }
        }
    });

    if (steeringParts.length > 0) {
        steeringWheel = new THREE.Group();
        const pivotPart = ferrariModel.getObjectByName('steering_centre') || steeringParts[0];

        // Match the pivot part's world transform
        ferrariModel.updateMatrixWorld(true);
        pivotPart.getWorldPosition(steeringWheel.position);
        pivotPart.getWorldQuaternion(steeringWheel.quaternion);

        scene.add(steeringWheel); // Move to scene to use .attach() safely

        steeringParts.forEach(part => {
            steeringWheel!.attach(part);
        });

        ferrariModel.add(steeringWheel); // Add as child of model
        ferrariModel.worldToLocal(steeringWheel.position); // Back to local space
        // Reset rotation for local animation (the attach() preserved the orientation)
    }

    // Offset the body only within the master wrapper
    // The model's origin is at its bottom, physics center is middle.
    ferrariModel.position.y = -0.52;
    car.add(ferrariModel);
    // AO Shadow Plane from User Reference
    new THREE.TextureLoader().load('models/ferrari/ferrari_ao.png', (shadow) => {
        const mesh = new THREE.Mesh(
            new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4),
            new THREE.MeshBasicMaterial({
                map: shadow, blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, premultipliedAlpha: true
            })
        );
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.01;
        mesh.renderOrder = 2;
        ferrariModel.add(mesh); // Add to model
    });

    // Use a proxy box for physics registration
    proxyBox = new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 4.2));
    proxyBox.position.set(10, 0.5, 0); // Start on the right shoulder (sideway)
    proxyBox.visible = false;
    scene.add(proxyBox);

    physics.addMesh(proxyBox, 1500, 0.5);
    chassis = proxyBox.userData.physics.body;
    vehicleController = physics.world.createVehicleController(chassis);

    // Sync camera state with spawn position to prevent jump
    lastCarPosition.set(10, 0.5, 0);

    wheels = [];
    // Ferrari wheel positions - shifted forward to match wells
    addWheel(0, { x: -0.9, y: 0.0, z: -1.15 });
    addWheel(1, { x: 0.9, y: 0.0, z: -1.15 });
    addWheel(2, { x: -0.9, y: 0.0, z: 1.50 });
    addWheel(3, { x: 0.9, y: 0.0, z: 1.50 });

    vehicleController.setWheelSteering(0, Math.PI / 4);
    vehicleController.setWheelSteering(1, Math.PI / 4);
}

function addWheel(index: number, pos: any) {
    const wheelRadius = 0.4;
    const wheelWidth = 0.4;
    const suspensionRestLength = 0.3; // Slammed sports car stance
    const wheelDirection = { x: 0, y: -1, z: 0 };
    const wheelAxle = { x: -1, y: 0, z: 0 };

    vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
    vehicleController.setWheelSuspensionStiffness(index, 30.0);
    vehicleController.setWheelFrictionSlip(index, 1000.0);
    vehicleController.setWheelSteering(index, pos.z < 0);

    // Create a hidden placeholder to track physics
    const wheel = new THREE.Object3D();
    wheel.position.copy(pos);
    wheels.push(wheel);
    car.add(wheel);

    // Try to find the actual Ferrari wheel in the scene and parent it to our proxy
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

    // Calculate speed based on linear velocity (forward/backward)
    const linvel = chassis.linvel();
    const velocity = new THREE.Vector3(linvel.x, linvel.y, linvel.z);

    // Project velocity onto car's forward axis to get speed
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

        // Accumulate rotation
        wheelRotations[index] += rotationIncrement;
        const rotationRad = wheelRotations[index];

        wheel.position.y = connection - suspension;
        wheelSteeringQuat.setFromAxisAngle(up, steering);
        wheelRotationQuat.setFromAxisAngle(axle, rotationRad);
        wheel.quaternion.multiplyQuaternions(wheelSteeringQuat, wheelRotationQuat);
    });

    if (steeringWheel) {
        const steering = vehicleController.wheelSteering(0) || 0;
        // Reduce multiplier for a more realistic visual rotation
        steeringWheel.rotation.y = -steering * 3;
    }
}

function updateCarControl() {
    if (!chassis || !chassis.isValid()) return;
    if (movement.reset) {
        // Reset to shoulder position (parking sideway)
        chassis.setTranslation({ x: 10, y: 1, z: 0 }, true);
        chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
        chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
        movement.accelerateForce.value = 0;
        movement.brakeForce.value = 0;
        return;
    }

    let accelerateForce = 0;
    if (movement.forward < 0) {
        accelerateForce = movement.accelerateForce.value - movement.accelerateForce.step;
        if (accelerateForce < movement.accelerateForce.min) accelerateForce = movement.accelerateForce.min;
    } else if (movement.forward > 0) {
        accelerateForce = movement.accelerateForce.value + movement.accelerateForce.step;
        if (accelerateForce > movement.accelerateForce.max) accelerateForce = movement.accelerateForce.max;
    } else {
        if (chassis.isSleeping()) chassis.wakeUp();
    }
    movement.accelerateForce.value = accelerateForce;

    let brakeForce = 0;
    if (movement.brake > 0) {
        brakeForce = movement.brakeForce.value + movement.brakeForce.step;
        if (brakeForce > movement.brakeForce.max) brakeForce = movement.brakeForce.max;
    }
    movement.brakeForce.value = brakeForce;

    const engineForce = accelerateForce;
    vehicleController.setWheelEngineForce(0, engineForce);
    vehicleController.setWheelEngineForce(1, engineForce);
    vehicleController.setWheelEngineForce(2, engineForce);
    vehicleController.setWheelEngineForce(3, engineForce);

    const linvel = chassis.linvel();
    const speed = Math.sqrt(linvel.x * linvel.x + linvel.y * linvel.y + linvel.z * linvel.z);

    // Progressive Steering Rack
    const steerTarget = movement.right; // 1, -1, or 0
    const steerRate = 1.5; // Units per second
    const dt = 1 / 60;

    if (steerTarget !== 0) {
        movement.steeringValue += steerTarget * steerRate * dt;
    } else {
        // Return to center
        if (movement.steeringValue > 0) {
            movement.steeringValue = Math.max(0, movement.steeringValue - steerRate * 1.5 * dt);
        } else if (movement.steeringValue < 0) {
            movement.steeringValue = Math.min(0, movement.steeringValue + steerRate * 1.5 * dt);
        }
    }
    // Clamp steering value
    movement.steeringValue = Math.max(-1, Math.min(1, movement.steeringValue));

    // Scale max steering angle down even more aggressively
    const baseSteerAngle = Math.PI / 4;
    const speedFactor = Math.max(0.15, 1.0 - (speed / 60)); // Taper down to 15% authority at 60m/s
    const dynamicSteerAngle = baseSteerAngle * speedFactor;

    // Use steeringValue instead of direct movement.right
    const steering = dynamicSteerAngle * movement.steeringValue;

    vehicleController.setWheelSteering(0, steering);
    vehicleController.setWheelSteering(1, steering);

    // Steer-Aware Velocity Capping (Lowered to 70 m/s base)
    // Reduce max speed further if the user is steering hard
    const steerIntensity = Math.abs(steering) / baseSteerAngle;
    const baseMaxSpeed = 70;
    const finalMaxSpeed = baseMaxSpeed * (1.0 - steerIntensity * 0.4); // Drop cap by up to 40% during hard turns

    if (speed > finalMaxSpeed) {
        const factor = finalMaxSpeed / speed;
        chassis.setLinvel({ x: linvel.x * factor, y: linvel.y * factor, z: linvel.z * factor }, true);
    }

    const wheelBrake = movement.brake * brakeForce;
    vehicleController.setWheelBrake(0, wheelBrake);
    vehicleController.setWheelBrake(1, wheelBrake);
    vehicleController.setWheelBrake(2, wheelBrake);
    vehicleController.setWheelBrake(3, wheelBrake);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
    if (!physics || !physics.world) return;

    // 0. Manual Physics Step (Synchronized)
    physics.step();

    // 1. Logic & World Updates (Before physics modifications)
    if (car) {
        worldManager.update(car.position.z, scene, physics);
        trafficManager.update(car.position.z, scene, physics);
    }

    // 2. Control Updates 
    if (vehicleController && chassis && chassis.isValid()) {
        updateCarControl();
        vehicleController.updateVehicle(1 / 60);
    }

    // 3. Physics Visual Sync
    if (chassis && car && proxyBox && chassis.isValid()) {
        car.position.copy(proxyBox.position);
        car.quaternion.copy(proxyBox.quaternion);
    }

    if (vehicleController) {
        updateWheels();
    }

    if (controls && car) {
        if (viewMode === 'third') {
            // Pinned Follow: Maintain relative offset as car moves
            const delta = new THREE.Vector3().subVectors(car.position, lastCarPosition);
            camera.position.add(delta);
            lastCarPosition.copy(car.position);

            controls.target.copy(car.position);
            controls.update();
        } else {
            // First Person View 
            const cameraOffset = new THREE.Vector3(-0.35, 0.50, 0.2);
            cameraOffset.applyQuaternion(car.quaternion);
            camera.position.copy(car.position).add(cameraOffset);

            // Combine car rotation with mouse look
            const carQuat = car.quaternion.clone();
            const yawQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), lookYaw);
            const pitchQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), lookPitch);

            // Order: Car Rotation -> Head Yaw -> Head Pitch
            camera.quaternion.copy(carQuat).multiply(yawQuat).multiply(pitchQuat);
        }
    }
    if (physicsHelper) physicsHelper.update();
    renderer.render(scene, camera);
    stats.update();
}
