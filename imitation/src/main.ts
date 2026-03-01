import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RapierPhysics } from './physics';
import { RapierHelper } from 'three/addons/helpers/RapierHelper.js';
import Stats from 'three/addons/libs/stats.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { HUDManager } from './hud';
import { DataRecorder } from './ai/recorder';
import { ImitationTrainer } from './ai/trainer';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';


let camera: THREE.PerspectiveCamera, scene: THREE.Scene, renderer: THREE.WebGLRenderer, stats: any;
let composer: EffectComposer;
let minimapCamera: THREE.OrthographicCamera, minimapRenderer: THREE.WebGLRenderer;
let sunLight: THREE.DirectionalLight;

let physics: any, physicsHelper: any, controls: OrbitControls;
let car: any, chassis: any, wheels: THREE.Object3D[], movement: any, vehicleController: any;
let ferrariModel: THREE.Group;
let proxyBox: THREE.Mesh, wheelRotations: number[] = [0, 0, 0, 0];
let viewMode: 'third' | 'first' = 'third';
let lookYaw = 0, lookPitch = 0, steeringWheel: THREE.Object3D | null = null;
let lastCarPosition = new THREE.Vector3();
let hud: HUDManager;
const recorder = new DataRecorder();
const trainer = new ImitationTrainer();
let indicators = { left: false, right: false, hazards: false };
let indicatorTimer = 0;
let indicatorFlash = false;
let indicatorMeshes: THREE.Mesh[] = [];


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
        new THREE.TextureLoader().load('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/textures/grid.png', (texture: THREE.Texture) => {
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
    laneIndex: number;
    isChangingLane: boolean = false;
    laneChangeCooldown: number = 0;
    indicatorLeftMeshes: THREE.Mesh[] = [];
    indicatorRightMeshes: THREE.Mesh[] = [];
    currentTilt: number = 0;

    constructor(zOffset: number, lane: number, scene: THREE.Scene, physics: any) {
        const lanePositions = [-6, -2, 2, 6];
        this.laneIndex = lane;
        this.laneX = lanePositions[lane];
        this.directionZ = lane < 2 ? 1 : -1;
        this.targetSpeed = 10 + Math.random() * 15;

        const geometry = new THREE.BoxGeometry(2, 1.2, 4);
        const material = new THREE.MeshStandardMaterial({ color: 0xffa500 });
        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.castShadow = true;

        this.mesh.position.set(this.laneX, 0.6, zOffset);
        scene.add(this.mesh);

        physics.addMesh(this.mesh, 1500);
        this.physicsBody = this.mesh.userData.physics.body;
        if (this.directionZ > 0) this.mesh.rotation.y = Math.PI;

        // Add indicators to AI vehicle
        const indicatorGeo = new THREE.SphereGeometry(0.08, 8, 8);
        const indicatorMat = new THREE.MeshStandardMaterial({ color: 0xffaa00, emissive: 0xffaa00, emissiveIntensity: 0 });

        const positions = [
            { x: -1.05, y: 0.2, z: -1.9, side: 'left' },
            { x: 1.05, y: 0.2, z: -1.9, side: 'right' },
            { x: -1.05, y: 0.2, z: 1.9, side: 'left' },
            { x: 1.05, y: 0.2, z: 1.9, side: 'right' }
        ];

        positions.forEach(pos => {
            const m = new THREE.Mesh(indicatorGeo, indicatorMat.clone());
            m.position.set(pos.x, pos.y, pos.z);
            m.visible = false;
            this.mesh.add(m);
            if (pos.side === 'left') this.indicatorLeftMeshes.push(m);
            else this.indicatorRightMeshes.push(m);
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

        // Physics
        const targetVelZ = this.directionZ * currentTargetSpeed;
        const currentLinvel = this.physicsBody.linvel();
        const dx = this.laneX - pos.x;

        // Much slower lateral movement for "realism": 0.6 instead of 1.5
        const lateralVelTarget = dx * 0.6;
        const lateralVel = lateralVelTarget;

        this.physicsBody.setLinvel({
            x: lateralVel,
            y: currentLinvel.y,
            z: targetVelZ
        }, true);

        if (this.isChangingLane && Math.abs(dx) < 0.1) {
            this.isChangingLane = false;
        }

        const distZ = pos.z - playerZ;
        this.mesh.visible = distZ < 350 && distZ > -950;
        this.mesh.position.copy(pos);

        // Add visual tilt to simulate steering
        const currentRotation = this.physicsBody.rotation();
        const quat = new THREE.Quaternion(currentRotation.x, currentRotation.y, currentRotation.z, currentRotation.w);

        // Determine local turning intent
        const turningRight = dx > 0.1;
        const turningLeft = dx < -0.1;

        // Progressive tilt/yaw towards target lane
        const targetTilt = turningRight ? -0.15 : (turningLeft ? 0.15 : 0);
        this.currentTilt += (targetTilt - this.currentTilt) * 0.05;

        if (Math.abs(this.currentTilt) > 0.001) {
            const tiltQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.currentTilt);
            quat.multiply(tiltQuat);
        }
        this.mesh.quaternion.copy(quat);

        // Update AI Indicators
        if (indicatorFlash) {
            const leftActive = this.isChangingLane && turningLeft;
            const rightActive = this.isChangingLane && turningRight;

            this.indicatorLeftMeshes.forEach(m => {
                m.visible = leftActive;
                (m.material as THREE.MeshStandardMaterial).emissiveIntensity = leftActive ? 10 : 0;
            });
            this.indicatorRightMeshes.forEach(m => {
                m.visible = rightActive;
                (m.material as THREE.MeshStandardMaterial).emissiveIntensity = rightActive ? 10 : 0;
            });
        } else {
            this.indicatorLeftMeshes.forEach(m => m.visible = false);
            this.indicatorRightMeshes.forEach(m => m.visible = false);
        }
    }

    dispose(scene: THREE.Scene, physics: any) {
        scene.remove(this.mesh);
        if (this.mesh.geometry) this.mesh.geometry.dispose();
        if (this.mesh.material) {
            if (Array.isArray(this.mesh.material)) {
                this.mesh.material.forEach(m => (m as any).dispose());
            } else {
                (this.mesh.material as any).dispose();
            }
        }
        this.indicatorLeftMeshes.forEach(m => (m.material as THREE.Material).dispose());
        this.indicatorRightMeshes.forEach(m => (m.material as THREE.Material).dispose());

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

    sunLight = new THREE.DirectionalLight(0xffffff, 4);
    sunLight.position.set(0, 12.5, 12.5);
    sunLight.castShadow = true;
    sunLight.shadow.radius = 3;
    sunLight.shadow.mapSize.width = 2048;
    sunLight.shadow.mapSize.height = 2048;

    const size = 40;
    sunLight.shadow.camera.left = -size;
    sunLight.shadow.camera.bottom = -size;
    sunLight.shadow.camera.right = size;
    sunLight.shadow.camera.top = size;
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 50;
    scene.add(sunLight);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    document.body.appendChild(renderer.domElement);
    renderer.setAnimationLoop(animate);

    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));

    const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 1.5, 0.4, 0.85);
    bloomPass.threshold = 1.0; // High threshold to only bloom the indicators
    bloomPass.strength = 1.5;
    bloomPass.radius = 0.5;
    composer.addPass(bloomPass);

    composer.addPass(new OutputPass());

    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 2, 0);
    controls.update();

    // Minimap setup
    const minimapSize = 40;
    minimapCamera = new THREE.OrthographicCamera(
        -minimapSize, minimapSize,
        minimapSize, -minimapSize,
        1, 1000
    );
    minimapCamera.position.set(0, 50, 0);
    minimapCamera.lookAt(0, 0, 0);

    minimapRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    minimapRenderer.setSize(180, 180);
    minimapRenderer.setPixelRatio(window.devicePixelRatio);
    const container = document.getElementById('minimap-container');
    if (container) container.appendChild(minimapRenderer.domElement);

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
            hud.updateViewMode(viewMode);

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
        if (e.key === 'q') {
            indicators.left = !indicators.left;
            if (indicators.left) indicators.right = false;
        }
        if (e.key === 'e') {
            indicators.right = !indicators.right;
            if (indicators.right) indicators.left = false;
        }
        if (e.key === 'h') {
            indicators.hazards = !indicators.hazards;
        }
    });

    window.addEventListener('keyup', (e) => {
        if (e.key === 'w' || e.key === 's' || e.key === 'ArrowUp' || e.key === 'ArrowDown') movement.forward = 0;
        if (e.key === 'a' || e.key === 'd' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') movement.right = 0;
        if (e.key === 'r') movement.reset = false;
        if (e.key === ' ') movement.brake = 0;
    });

    // ====== IMITATION LEARNING CONTROLS ======
    window.addEventListener('keydown', (e) => {
        // L = toggle recording
        if (e.key === 'l' || e.key === 'L') {
            const isRec = recorder.toggleRecording();
            const indicator = document.getElementById('rec-indicator');
            if (indicator) indicator.classList.toggle('hidden', !isRec);
        }
        // K = download recorded data
        if (e.key === 'k' || e.key === 'K') {
            recorder.downloadData();
        }
        // T = toggle training panel
        if (e.key === 't' || e.key === 'T') {
            const panel = document.getElementById('il-panel');
            if (panel) panel.classList.toggle('hidden');
        }
    });

    // ====== TRAINING PANEL HANDLERS ======
    const loadBtn = document.getElementById('il-load-btn');
    const trainBtn = document.getElementById('il-train-btn') as HTMLButtonElement;
    const exportBtn = document.getElementById('il-export-btn') as HTMLButtonElement;
    const fileInput = document.getElementById('il-file-input') as HTMLInputElement;

    function updateILPanel(status: ReturnType<typeof trainer.getStatus>) {
        const sampleEl = document.getElementById('il-sample-count');
        const statusEl = document.getElementById('il-status');
        if (sampleEl) sampleEl.textContent = `${status.dataSize}`;
        if (statusEl) statusEl.textContent = status.isTraining ? 'Training...' : 'Ready';
    }

    loadBtn?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
        if (fileInput.files && fileInput.files[0]) {
            await trainer.loadFromFile(fileInput.files[0]);
            const status = trainer.getStatus();
            updateILPanel(status);
            if (trainBtn) trainBtn.disabled = status.dataSize === 0;
        }
    });

    trainBtn?.addEventListener('click', async () => {
        if (trainBtn) trainBtn.disabled = true;
        const statusEl = document.getElementById('il-status');
        if (statusEl) statusEl.textContent = 'Training...';

        // Also load from recorder if trainer has no data but recorder does
        if (trainer.getStatus().dataSize === 0 && recorder.sampleCount > 0) {
            trainer.loadData(recorder.getSamples());
        }

        await trainer.train(200, 0.005, (epoch, loss) => {
            const lossEl = document.getElementById('il-loss');
            const epochEl = document.getElementById('il-epoch');
            if (lossEl) lossEl.textContent = loss.toFixed(6);
            if (epochEl) epochEl.textContent = `${epoch}/200`;
        });

        if (statusEl) statusEl.textContent = 'Done';
        if (exportBtn) exportBtn.disabled = false;
        if (trainBtn) trainBtn.disabled = false;
    });

    exportBtn?.addEventListener('click', () => {
        trainer.downloadBrain();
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

    hud = new HUDManager();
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
    ferrariModel = gltf.scene;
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
    new THREE.TextureLoader().load('models/ferrari/ferrari_ao.png', (shadow: THREE.Texture) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4), new THREE.MeshBasicMaterial({ map: shadow, blending: THREE.MultiplyBlending, toneMapped: false, transparent: true, premultipliedAlpha: true }));
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.01;
        mesh.renderOrder = 2;
        ferrariModel.add(mesh);
    });

    // Indicators
    const indicatorGeo = new THREE.SphereGeometry(0.05, 8, 8);
    const indicatorMat = new THREE.MeshStandardMaterial({ color: 0xffaa00, emissive: 0xffaa00, emissiveIntensity: 0 });

    const positions = [
        { x: -0.69, y: 0.6, z: -1.83 }, // Front Left
        { x: 0.69, y: 0.6, z: -1.83 },  // Front Right
        { x: -0.77, y: 0.88, z: 2.03 },  // Rear Left
        { x: 0.77, y: 0.88, z: 2.03 }    // Rear Right
    ];

    indicatorMeshes = positions.map(pos => {
        const m = new THREE.Mesh(indicatorGeo, indicatorMat.clone());
        m.position.set(pos.x, pos.y, pos.z);
        m.visible = false;
        ferrariModel.add(m);
        return m;
    });

    proxyBox = new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 4.2));
    proxyBox.position.set(10, 0.5, 0);
    proxyBox.visible = false;
    scene.add(proxyBox);

    physics.addMesh(proxyBox, 1500, 0.5, 0.1, 0.5); // Add slight linear damping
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

    // Auto-braking (Engine Braking)
    let autoBrake = 0;
    if (movement.forward === 0 && movement.brake === 0 && speed > 0.1) {
        autoBrake = 5; // Small constant braking force
    }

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

    const wheelBrake = (movement.brake * brakeForce) + autoBrake;
    for (let i = 0; i < 4; i++) vehicleController.setWheelBrake(i, wheelBrake);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (composer) composer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
    if (!physics || !physics.world) return;
    physics.step();

    // Indicator logic
    indicatorTimer += 1 / 60;
    if (indicatorTimer > 0.4) {
        indicatorTimer = 0;
        indicatorFlash = !indicatorFlash;
    }

    if (hud) {
        hud.updateIndicators({
            left: (indicators.left || indicators.hazards) && indicatorFlash,
            right: (indicators.right || indicators.hazards) && indicatorFlash
        });

        // Wrong Way Detection
        if (car && chassis) {
            const pos = car.position;
            const linvel = chassis.linvel();
            const threshold = 5.0; // Minimal speed to trigger

            let isWrongWay = false;
            // Left side (Traffic moves +Z): Wrong if moving -Z
            if (pos.x < 0 && linvel.z < -threshold) {
                isWrongWay = true;
            }
            // Right side (Traffic moves -Z): Wrong if moving +Z
            else if (pos.x > 0 && linvel.z > threshold) {
                isWrongWay = true;
            }

            hud.updateWrongWay(isWrongWay);
        }
    }

    if (indicatorMeshes.length === 4) {
        const leftActive = (indicators.left || indicators.hazards) && indicatorFlash;
        const rightActive = (indicators.right || indicators.hazards) && indicatorFlash;

        // indicatorMeshes indices: 0:FL, 1:FR, 2:RL, 3:RR
        [0, 2].forEach(i => {
            (indicatorMeshes[i].material as THREE.MeshStandardMaterial).emissiveIntensity = leftActive ? 10 : 0;
            indicatorMeshes[i].visible = leftActive;
        });
        [1, 3].forEach(i => {
            (indicatorMeshes[i].material as THREE.MeshStandardMaterial).emissiveIntensity = rightActive ? 10 : 0;
            indicatorMeshes[i].visible = rightActive;
        });
    }

    if (car) {
        worldManager.update(car.position.z, scene, physics);
        trafficManager.update(car.position.z, scene, physics);
    }

    if (vehicleController && chassis && chassis.isValid()) {
        updateCarControl();
        vehicleController.updateVehicle(1 / 60);
    }

    // ====== IMITATION LEARNING: Record driving data ======
    if (recorder.isRecording && car && chassis && chassis.isValid()) {
        const linvel = chassis.linvel();
        const speed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);
        // Car heading from quaternion
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(car.quaternion);
        const heading = Math.atan2(-forward.x, -forward.z);

        // Collect traffic meshes
        const trafficMeshes = trafficManager.vehicles.map(v => v.mesh);

        recorder.recordFrame(
            car.position,
            heading,
            speed,
            movement.steeringValue,
            movement.accelerateForce.value,
            trafficMeshes
        );

        // Update recording indicator
        const countEl = document.getElementById('rec-count');
        if (countEl) countEl.textContent = `${recorder.sampleCount} samples`;

        // Update IL panel sample count
        const sampleCountEl = document.getElementById('il-sample-count');
        if (sampleCountEl) sampleCountEl.textContent = `${recorder.sampleCount}`;

        // Enable train button if we have data
        const tBtn = document.getElementById('il-train-btn') as HTMLButtonElement;
        if (tBtn && recorder.sampleCount > 0) tBtn.disabled = false;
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
    if (chassis && chassis.isValid()) {
        const linvel = chassis.linvel();
        const speed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);
        hud.updateSpeed(speed);

        // Simple gear logic: if we are pressing 's' and moving backwards, show R
        const isReverse = movement.forward > 0 && linvel.z > 0.1;
        hud.updateGear(isReverse ? 'R' : 'D');
    }

    if (car && sunLight) {
        sunLight.position.set(car.position.x + 0, car.position.y + 12.5, car.position.z + 12.5);
        sunLight.target.position.set(car.position.x, car.position.y, car.position.z);
        sunLight.target.updateMatrixWorld();
    }

    if (physicsHelper) physicsHelper.update();
    if (composer) composer.render();
    else renderer.render(scene, camera);

    if (minimapCamera && minimapRenderer && car) {
        minimapCamera.position.set(car.position.x, 100, car.position.z);
        minimapCamera.lookAt(car.position.x, 0, car.position.z);
        minimapRenderer.render(scene, minimapCamera);
    }

    stats.update();
}
