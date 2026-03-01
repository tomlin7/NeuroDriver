import * as THREE from 'three';
import { RapierPhysics } from './physics';
import { RapierHelper } from 'three/addons/helpers/RapierHelper.js';
import Stats from 'three/addons/libs/stats.module.js';
import { TrainingManager } from './ai/training';

/**
 * TRAINING MODE — Neuroevolution Driving Simulator
 * 
 * No player car, no trees, no post-processing, no infinite chunking.
 * Fixed level with road, lanes, and AI traffic.
 * Free-flying camera with toggle to follow best car.
 */

let camera: THREE.PerspectiveCamera, scene: THREE.Scene, renderer: THREE.WebGLRenderer, stats: any;
let minimapCamera: THREE.OrthographicCamera, minimapRenderer: THREE.WebGLRenderer;
let sunLight: THREE.DirectionalLight;

let physics: any, physicsHelper: any;

// Camera state
let cameraMode: 'free' | 'follow' = 'free';
const cameraVelocity = new THREE.Vector3();
const cameraKeys = { up: false, down: false, left: false, right: false, ascend: false, descend: false };
const cameraSpeed = 40;
let cameraYaw = 0;
let cameraPitch = -0.3;
let isMouseDown = false;

// Training
let trainingManager: TrainingManager;

// AI Traffic
let indicatorTimer = 0;
let indicatorFlash = false;

// Fixed Level
const LEVEL_LENGTH = 800;       // 800 meters of road
const ROAD_WIDTH = 24;
const LANE_POSITIONS = [-6, -2, 2, 6]; // 4 lanes same as original

// Road wall meshes (added to scene for raycast detection)
let wallMeshes: THREE.Mesh[] = [];

// AI Traffic (right-side oncoming)
class AIVehicle {
    mesh: THREE.Mesh;
    physicsBody: any;
    targetSpeed: number;
    laneX: number;
    directionZ: number;
    laneIndex: number;
    isChangingLane: boolean = false;
    laneChangeCooldown: number = 0;
    currentTilt: number = 0;

    constructor(zOffset: number, lane: number, scene: THREE.Scene, physics: any) {
        this.laneIndex = lane;
        this.laneX = LANE_POSITIONS[lane];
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
    }

    update(allVehicles: AIVehicle[], obstacleMeshes: THREE.Mesh[]) {
        if (!this.physicsBody) return;

        const pos = this.physicsBody.translation();
        this.laneChangeCooldown -= 1 / 60;

        let currentTargetSpeed = this.targetSpeed;

        const scanAhead = 40;

        // Scan other traffic vehicles
        for (const other of allVehicles) {
            if (other === this) continue;
            const otherPos = other.physicsBody.translation();
            const sameLane = Math.abs(otherPos.x - this.laneX) < 1.0;
            const isAhead = (this.directionZ < 0) ? (otherPos.z < pos.z) : (otherPos.z > pos.z);
            const dist = Math.abs(otherPos.z - pos.z);

            if (sameLane && isAhead && dist < scanAhead) {
                let leaderSpeed = other.targetSpeed;
                if (dist < 20) leaderSpeed -= (20 - dist) * 0.8;
                currentTargetSpeed = Math.min(currentTargetSpeed, leaderSpeed);
            }
        }

        // Scan agent cars (obstacle meshes)
        for (const mesh of obstacleMeshes) {
            const mPos = mesh.position;
            const sameLane = Math.abs(mPos.x - this.laneX) < 2.0;
            const isAhead = (this.directionZ < 0) ? (mPos.z < pos.z) : (mPos.z > pos.z);
            const dist = Math.abs(mPos.z - pos.z);

            if (sameLane && isAhead && dist < scanAhead) {
                // Treat agent as a slow/stopped obstacle
                const approachSpeed = Math.max(0, this.targetSpeed - (scanAhead - dist) * 0.6);
                currentTargetSpeed = Math.min(currentTargetSpeed, approachSpeed);
            }
        }

        // Physics
        const targetVelZ = this.directionZ * currentTargetSpeed;
        const currentLinvel = this.physicsBody.linvel();
        const dx = this.laneX - pos.x;
        const lateralVel = dx * 0.6;

        this.physicsBody.setLinvel({ x: lateralVel, y: currentLinvel.y, z: targetVelZ }, true);

        if (this.isChangingLane && Math.abs(dx) < 0.1) {
            this.isChangingLane = false;
        }

        this.mesh.position.copy(pos);

        const currentRotation = this.physicsBody.rotation();
        const quat = new THREE.Quaternion(currentRotation.x, currentRotation.y, currentRotation.z, currentRotation.w);
        const turningRight = dx > 0.1;
        const turningLeft = dx < -0.1;
        const targetTilt = turningRight ? -0.15 : (turningLeft ? 0.15 : 0);
        this.currentTilt += (targetTilt - this.currentTilt) * 0.05;
        if (Math.abs(this.currentTilt) > 0.001) {
            const tiltQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.currentTilt);
            quat.multiply(tiltQuat);
        }
        this.mesh.quaternion.copy(quat);
    }

    dispose(scene: THREE.Scene, physics: any) {
        scene.remove(this.mesh);
        if (this.mesh.geometry) this.mesh.geometry.dispose();
        if (this.mesh.material) (this.mesh.material as any).dispose();
        if (this.physicsBody) {
            try { physics.world.removeRigidBody(this.physicsBody); } catch (e) { }
            this.physicsBody = null;
        }
    }
}

class TrafficManager {
    vehicles: AIVehicle[] = [];
    private sceneRef: THREE.Scene | null = null;
    private physicsRef: any = null;
    private spawnTimer: number = 0;
    private readonly TARGET_COUNT = 20;
    private readonly SPAWN_INTERVAL = 1.5; // seconds between spawn attempts

    initialize(scene: THREE.Scene, physics: any) {
        this.sceneRef = scene;
        this.physicsRef = physics;

        // Initial batch — spread across all 4 lanes
        for (let i = 0; i < this.TARGET_COUNT; i++) {
            const lane = i % 4; // All 4 lanes
            // Spread along the road, leaving the start zone clear
            const z = -(40 + Math.random() * (LEVEL_LENGTH - 80));
            this.trySpawn(z, lane);
        }
    }

    private trySpawn(z: number, lane: number): boolean {
        if (!this.sceneRef || !this.physicsRef) return false;
        // Check clearance — don't spawn on top of existing vehicles
        const laneX = LANE_POSITIONS[lane];
        const isClear = this.vehicles.every(v => {
            const vPos = v.mesh.position;
            return !(Math.abs(vPos.x - laneX) < 2 && Math.abs(vPos.z - z) < 15);
        });
        if (isClear) {
            this.vehicles.push(new AIVehicle(z, lane, this.sceneRef, this.physicsRef));
            return true;
        }
        return false;
    }

    update(agentMeshes: THREE.Mesh[] = []) {
        if (!this.sceneRef || !this.physicsRef) return;

        // Update all vehicles
        for (const v of this.vehicles) {
            v.update(this.vehicles, agentMeshes);
        }

        // Despawn vehicles that left the road
        const toRemove: AIVehicle[] = [];
        for (const v of this.vehicles) {
            const pos = v.physicsBody ? v.physicsBody.translation() : v.mesh.position;
            // Gone past either end of the road (with some buffer)
            if (pos.z > 50 || pos.z < -(LEVEL_LENGTH + 50)) {
                toRemove.push(v);
            }
        }
        for (const v of toRemove) {
            v.dispose(this.sceneRef, this.physicsRef);
            this.vehicles.splice(this.vehicles.indexOf(v), 1);
        }

        // Continuous spawning — maintain target density
        this.spawnTimer += 1 / 60;
        if (this.spawnTimer >= this.SPAWN_INTERVAL && this.vehicles.length < this.TARGET_COUNT) {
            this.spawnTimer = 0;
            const lane = Math.floor(Math.random() * 4); // Any lane
            // Spawn at the entry edge for this lane's direction
            const z = lane < 2 ? -(LEVEL_LENGTH - 20) : -20;
            this.trySpawn(z, lane);
        }
    }

    getMeshes(): THREE.Mesh[] {
        return this.vehicles.map(v => v.mesh);
    }

    dispose(scene: THREE.Scene, physics: any) {
        for (const v of this.vehicles) {
            v.dispose(scene, physics);
        }
        this.vehicles = [];
    }
}

const trafficManager = new TrafficManager();

// ===================== UI REFERENCES =====================
let genLabel: HTMLElement | null;
let fitnessLabel: HTMLElement | null;
let aliveLabel: HTMLElement | null;
let bestFitnessLabel: HTMLElement | null;
let timerLabel: HTMLElement | null;
let speedValue: HTMLElement | null;
let speedNeedle: HTMLElement | null;
let followToggle: HTMLElement | null;
let raysToggle: HTMLElement | null;
let exportBtn: HTMLElement | null;
let importBtn: HTMLElement | null;
let resetBtn: HTMLElement | null;

let minimapToggleBtn: HTMLElement | null;
let speedometerContainer: HTMLElement | null;

let fitnessHistory: number[] = [];

init();

async function init() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbfd1e5);

    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);
    camera.position.set(4, 20, 30);
    cameraPitch = -0.4;
    cameraYaw = 0;

    const ambient = new THREE.HemisphereLight(0x555555, 0xFFFFFF, 1.0);
    scene.add(ambient);

    sunLight = new THREE.DirectionalLight(0xffffff, 4);
    sunLight.position.set(0, 12.5, 12.5);
    sunLight.castShadow = true;
    sunLight.shadow.radius = 3;
    sunLight.shadow.mapSize.width = 2048;
    sunLight.shadow.mapSize.height = 2048;

    const size = 60;
    sunLight.shadow.camera.left = -size;
    sunLight.shadow.camera.bottom = -size;
    sunLight.shadow.camera.right = size;
    sunLight.shadow.camera.top = size;
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 100;
    scene.add(sunLight);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    document.body.appendChild(renderer.domElement);
    renderer.setAnimationLoop(animate);

    // Overview camera — tall view matching road shape
    const ovW = 40; // world units wide
    const ovH = ovW * (360 / 248); // match panel aspect ratio
    minimapCamera = new THREE.OrthographicCamera(
        -ovW / 2, ovW / 2, ovH / 2, -ovH / 2, 1, 1000
    );
    minimapCamera.position.set(4, 100, -LEVEL_LENGTH / 2);
    minimapCamera.lookAt(4, 0, -LEVEL_LENGTH / 2);

    // Overview Panel (inline)
    const overviewDiv = document.getElementById('overview-renderer');
    if (overviewDiv) {
        minimapRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        minimapRenderer.setSize(248, 360); // Match CSS dimensions
        minimapRenderer.setPixelRatio(window.devicePixelRatio);
        overviewDiv.appendChild(minimapRenderer.domElement);
    }

    stats = new Stats();
    document.body.appendChild(stats.dom);

    // UI References
    genLabel = document.getElementById('gen-value');
    fitnessLabel = document.getElementById('fitness-value');
    aliveLabel = document.getElementById('alive-value');
    bestFitnessLabel = document.getElementById('best-fitness-value');
    timerLabel = document.getElementById('timer-value');
    speedValue = document.getElementById('speed-value');
    speedNeedle = document.getElementById('speed-needle');
    followToggle = document.getElementById('follow-toggle');
    raysToggle = document.getElementById('rays-toggle');
    exportBtn = document.getElementById('export-btn');
    importBtn = document.getElementById('import-btn');
    resetBtn = document.getElementById('reset-btn');
    minimapToggleBtn = document.getElementById('minimap-toggle');
    speedometerContainer = document.getElementById('speedometer-container');


    createGaugeTicks();
    setupControls();
    await initPhysics();
    onWindowResize();
}

function createGaugeTicks() {
    const ticksContainer = document.getElementById('gauge-ticks');
    if (!ticksContainer) return;

    for (let i = 0; i <= 180; i += 5) {
        const angle = -150 + (i / 180) * 300;
        const isMajor = i % 20 === 0;
        const tick = document.createElementNS("http://www.w3.org/2000/svg", "line");

        const r1 = isMajor ? 82 : 86;
        const r2 = 90;

        const x1 = 100 + r1 * Math.cos((angle - 90) * Math.PI / 180);
        const y1 = 100 + r1 * Math.sin((angle - 90) * Math.PI / 180);
        const x2 = 100 + r2 * Math.cos((angle - 90) * Math.PI / 180);
        const y2 = 100 + r2 * Math.sin((angle - 90) * Math.PI / 180);

        tick.setAttribute("x1", x1.toString());
        tick.setAttribute("y1", y1.toString());
        tick.setAttribute("x2", x2.toString());
        tick.setAttribute("y2", y2.toString());
        tick.setAttribute("stroke", isMajor ? "white" : "rgba(255,255,255,0.4)");
        tick.setAttribute("stroke-width", isMajor ? "2" : "1");
        ticksContainer.appendChild(tick);

        if (isMajor) {
            const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
            const tr = 72;
            const tx = 100 + tr * Math.cos((angle - 90) * Math.PI / 180);
            const ty = 100 + tr * Math.sin((angle - 90) * Math.PI / 180);

            text.setAttribute("x", tx.toString());
            text.setAttribute("y", (ty + 3).toString());
            text.setAttribute("text-anchor", "middle");
            text.setAttribute("fill", "#888");
            text.setAttribute("font-size", "7");
            text.setAttribute("font-weight", "700");
            text.textContent = i.toString();
            ticksContainer.appendChild(text);
        }
    }
}

function setupControls() {
    // Camera movement
    window.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp' || e.key === 'w') cameraKeys.up = true;
        if (e.key === 'ArrowDown' || e.key === 's') cameraKeys.down = true;
        if (e.key === 'ArrowLeft' || e.key === 'a') cameraKeys.left = true;
        if (e.key === 'ArrowRight' || e.key === 'd') cameraKeys.right = true;
        if (e.key === 'q') cameraKeys.ascend = true;
        if (e.key === 'e') cameraKeys.descend = true;
        if (e.key === 'Shift') cameraKeys.ascend = true;
        if (e.key === ' ') cameraKeys.descend = true;
    });

    window.addEventListener('keyup', (e) => {
        if (e.key === 'ArrowUp' || e.key === 'w') cameraKeys.up = false;
        if (e.key === 'ArrowDown' || e.key === 's') cameraKeys.down = false;
        if (e.key === 'ArrowLeft' || e.key === 'a') cameraKeys.left = false;
        if (e.key === 'ArrowRight' || e.key === 'd') cameraKeys.right = false;
        if (e.key === 'q') cameraKeys.ascend = false;
        if (e.key === 'e') cameraKeys.descend = false;
        if (e.key === 'Shift') cameraKeys.ascend = false;
        if (e.key === ' ') cameraKeys.descend = false;
    });

    // Camera look with mouse drag
    renderer.domElement.addEventListener('mousedown', () => { isMouseDown = true; });
    window.addEventListener('mouseup', () => { isMouseDown = false; });
    window.addEventListener('mousemove', (e) => {
        if (!isMouseDown) return;
        cameraYaw -= e.movementX * 0.003;
        cameraPitch -= e.movementY * 0.003;
        cameraPitch = Math.max(-Math.PI / 2 + 0.1, Math.min(Math.PI / 2 - 0.1, cameraPitch));
    });

    // Scroll to zoom (change camera speed)
    renderer.domElement.addEventListener('wheel', (e) => {
        camera.fov = Math.max(20, Math.min(100, camera.fov + e.deltaY * 0.05));
        camera.updateProjectionMatrix();
    });

    // Follow toggle
    if (followToggle) {
        followToggle.addEventListener('click', () => {
            cameraMode = cameraMode === 'free' ? 'follow' : 'free';
            (followToggle as HTMLElement).textContent = cameraMode === 'follow' ? 'FOLLOWING' : 'FOLLOW';
            (followToggle as HTMLElement).classList.toggle('active', cameraMode === 'follow');

            // Show/hide speedometer based on mode
            if (speedometerContainer) {
                speedometerContainer.style.display = cameraMode === 'follow' ? 'block' : 'none';
            }
        });
    }

    // Sensor rays toggle
    if (raysToggle) {
        raysToggle.addEventListener('click', () => {
            trainingManager.showSensorRays = !trainingManager.showSensorRays;
            (raysToggle as HTMLElement).textContent = trainingManager.showSensorRays ? 'RAYS' : 'RAYS OFF';
            (raysToggle as HTMLElement).classList.toggle('active', trainingManager.showSensorRays);
        });
    }

    // Export
    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            const json = trainingManager.exportBestBrain();
            if (!json) { alert('No trained brain to export yet!'); return; }
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `brain_gen${trainingManager.generation}_fitness${trainingManager.bestFitnessAllTime.toFixed(0)}.json`;
            a.click();
            URL.revokeObjectURL(url);
        });
    }

    // Import
    if (importBtn) {
        importBtn.addEventListener('click', () => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json';
            input.onchange = (e) => {
                const file = (e.target as HTMLInputElement).files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const json = ev.target?.result as string;
                    trainingManager.importBrain(json);
                    alert('Brain imported! Next generation will use this brain.');
                };
                reader.readAsText(file);
            };
            input.click();
        });
    }

    // Reset training
    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            if (confirm('Reset all training progress?')) {
                trainingManager.despawnAll();
                trainingManager.generation = 1;
                trainingManager.bestFitness = 0;
                trainingManager.bestFitnessAllTime = 0;
                trainingManager.bestBrain = null;
                trainingManager.bestBrainAllTime = null;
                fitnessHistory = [];
                trainingManager.initialize(scene, physics);
            }
        });
    }

    // Minimap toggle (show/hide overview panel)
    if (minimapToggleBtn) {
        const overviewPanel = document.getElementById('overview-panel');
        minimapToggleBtn.addEventListener('click', () => {
            if (overviewPanel) {
                const isVisible = overviewPanel.style.display !== 'none';
                overviewPanel.style.display = isVisible ? 'none' : 'block';
                (minimapToggleBtn as HTMLElement).classList.toggle('active', !isVisible);
            }
        });
    }

    window.addEventListener('resize', onWindowResize, false);
}

async function initPhysics() {
    physics = await RapierPhysics();
    physicsHelper = new RapierHelper(physics.world);
    // Don't add physics helper to scene in training — too much clutter
    // scene.add(physicsHelper);

    createFixedLevel();

    // Initialize traffic FIRST so their meshes exist
    trafficManager.initialize(scene, physics);

    // Initialize training manager
    trainingManager = new TrainingManager({
        populationSize: 30,
        mutationRate: 0.3,
        mutationAmount: 0.15,
        eliteCount: 3,
        generationTimeLimit: 25,
        networkShape: [13, 10, 6, 3]
    });

    trainingManager.trafficMeshes = trafficManager.getMeshes();

    trainingManager.onGenerationEnd = (_gen, fitness) => {
        fitnessHistory.push(fitness);
        drawFitnessGraph();
    };

    trainingManager.initialize(scene, physics);

    // Hide speedometer initially (free camera mode)
    if (speedometerContainer) speedometerContainer.style.display = 'none';
}

/**
 * Create a FIXED-LENGTH level with road, lanes, markings, and a finish line.
 * NO infinite chunking. NO trees. All physics persists.
 */
function createFixedLevel() {
    // Ground
    const groundGeo = new THREE.BoxGeometry(100, 0.5, LEVEL_LENGTH);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0xFFFFFF });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.receiveShadow = true;
    ground.position.set(0, -0.25, -LEVEL_LENGTH / 2);
    scene.add(ground);

    // Grid texture
    new THREE.TextureLoader().load('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/textures/terrain/grasslight-big.jpg', (texture) => {
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.set(80, LEVEL_LENGTH / 1.25);
        (ground.material as THREE.MeshStandardMaterial).map = texture;
        (ground.material as THREE.MeshStandardMaterial).needsUpdate = true;
    });

    // Physics ground
    const physGround = new THREE.Mesh(new THREE.BoxGeometry(100, 0.5, LEVEL_LENGTH));
    physGround.position.set(0, -0.25, -LEVEL_LENGTH / 2);
    physGround.visible = false;
    scene.add(physGround);
    physics.addMesh(physGround, 0);

    // Asphalt road
    const roadGeo = new THREE.PlaneGeometry(ROAD_WIDTH, LEVEL_LENGTH);
    const roadMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a });
    const road = new THREE.Mesh(roadGeo, roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0.01, -LEVEL_LENGTH / 2);
    road.receiveShadow = true;
    scene.add(road);

    // Lane markings
    const createLine = (w: number, l: number, x: number, z: number, color: number = 0xffffff) => {
        const geo = new THREE.PlaneGeometry(w, l);
        const mat = new THREE.MeshStandardMaterial({ color });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(x, 0.02, z);
        scene.add(mesh);
    };

    // Dashed lane markings
    for (let i = 0; i < LEVEL_LENGTH; i += 10) {
        const z = -(i + 5);
        createLine(0.2, 5, 0, z);              // Center line
        createLine(0.1, 4, -4, z, 0x888888);   // Left lane separator
        createLine(0.1, 4, 4, z, 0x888888);    // Right lane separator
    }

    // Side solid lines
    createLine(0.3, LEVEL_LENGTH, -8, -LEVEL_LENGTH / 2); // Outer left
    createLine(0.3, LEVEL_LENGTH, 8, -LEVEL_LENGTH / 2);  // Outer right

    // ===== PHYSICAL ROAD WALLS =====
    // These are invisible tall boxes along both edges of the road.
    // Rays will physically hit them, and cars will collide with them.
    const wallHeight = 2;
    const wallThickness = 1;

    // Left wall
    const leftWallGeo = new THREE.BoxGeometry(wallThickness, wallHeight, LEVEL_LENGTH);
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xff3333, transparent: true, opacity: 0.15 });
    const leftWall = new THREE.Mesh(leftWallGeo, wallMat);
    leftWall.position.set(-13 - wallThickness / 2, wallHeight / 2, -LEVEL_LENGTH / 2);
    scene.add(leftWall);
    physics.addMesh(leftWall, 0); // mass=0 = static

    // Right wall
    const rightWallGeo = new THREE.BoxGeometry(wallThickness, wallHeight, LEVEL_LENGTH);
    const rightWall = new THREE.Mesh(rightWallGeo, wallMat.clone());
    rightWall.position.set(13 + wallThickness / 2, wallHeight / 2, -LEVEL_LENGTH / 2);
    scene.add(rightWall);
    physics.addMesh(rightWall, 0);

    // Store wall meshes for sensor raycasting
    wallMeshes = [leftWall, rightWall];

    // ===== FINISH LINE =====
    const finishGeo = new THREE.PlaneGeometry(ROAD_WIDTH, 2);
    const finishMat = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const finish = new THREE.Mesh(finishGeo, finishMat);
    finish.rotation.x = -Math.PI / 2;
    finish.position.set(0, 0.03, -LEVEL_LENGTH + 10);
    scene.add(finish);

    // Finish text
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 512, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 48px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('FINISH', 256, 48);
    const finishTexture = new THREE.CanvasTexture(canvas);
    const finishSignGeo = new THREE.PlaneGeometry(8, 1);
    const finishSignMat = new THREE.MeshBasicMaterial({ map: finishTexture });
    const finishSign = new THREE.Mesh(finishSignGeo, finishSignMat);
    finishSign.position.set(0, 2, -LEVEL_LENGTH + 10);
    scene.add(finishSign);

    // Start line
    const startGeo = new THREE.PlaneGeometry(ROAD_WIDTH, 1);
    const startMat = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
    const startLine = new THREE.Mesh(startGeo, startMat);
    startLine.rotation.x = -Math.PI / 2;
    startLine.position.set(0, 0.03, 2);
    scene.add(startLine);
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

// ===================== MAIN LOOP =====================

function animate() {
    if (!physics || !physics.world) return;
    const dt = 1 / 60;

    physics.step();

    // Indicator flash for traffic
    indicatorTimer += dt;
    if (indicatorTimer > 0.4) {
        indicatorTimer = 0;
        indicatorFlash = !indicatorFlash;
    }

    // Update traffic — pass agent meshes so traffic can see and avoid them
    trafficManager.update(trainingManager.getAliveMeshes());

    // Update training — pass traffic meshes + wall meshes as obstacles
    trainingManager.trafficMeshes = [...trafficManager.getMeshes(), ...wallMeshes];
    trainingManager.update(dt);

    // Update camera
    updateCamera(dt);

    // Update sun to follow camera
    if (sunLight) {
        sunLight.position.set(camera.position.x, camera.position.y + 20, camera.position.z + 20);
        sunLight.target.position.set(camera.position.x, 0, camera.position.z);
        sunLight.target.updateMatrixWorld();
    }

    // Update HUD
    updateHUD();

    // Render
    renderer.render(scene, camera);

    // Overview panel (always render when panel visible)
    const overviewPanel = document.getElementById('overview-panel');
    if (minimapCamera && minimapRenderer && overviewPanel && overviewPanel.style.display !== 'none') {
        const bestAgent = trainingManager.getBestAliveAgent();
        const centerZ = bestAgent ? bestAgent.mesh.position.z : -LEVEL_LENGTH / 2;
        minimapCamera.position.set(4, 100, centerZ);
        minimapCamera.lookAt(4, 0, centerZ);
        minimapRenderer.render(scene, minimapCamera);
    }

    if (physicsHelper) physicsHelper.update();
    stats.update();
}

function updateCamera(dt: number) {
    if (cameraMode === 'follow') {
        const best = trainingManager.getBestAliveAgent();
        if (best) {
            const targetPos = best.mesh.position.clone().add(new THREE.Vector3(0, 5, 12));
            camera.position.lerp(targetPos, 0.05);
            camera.lookAt(best.mesh.position);
        }
        return;
    }

    // Free camera movement
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    forward.y = 0;
    forward.normalize();

    const right = new THREE.Vector3();
    right.crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();

    const moveDir = new THREE.Vector3();
    if (cameraKeys.up) moveDir.add(forward);
    if (cameraKeys.down) moveDir.sub(forward);
    if (cameraKeys.left) moveDir.sub(right);
    if (cameraKeys.right) moveDir.add(right);
    if (cameraKeys.ascend) moveDir.y += 1;
    if (cameraKeys.descend) moveDir.y -= 1;

    if (moveDir.length() > 0) {
        moveDir.normalize().multiplyScalar(cameraSpeed * dt);
        cameraVelocity.lerp(moveDir, 0.2);
    } else {
        cameraVelocity.multiplyScalar(0.9);
    }

    camera.position.add(cameraVelocity);

    // Apply yaw/pitch rotation
    const euler = new THREE.Euler(cameraPitch, cameraYaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(euler);
}

function updateHUD() {
    if (genLabel) genLabel.textContent = trainingManager.generation.toString();
    if (fitnessLabel) fitnessLabel.textContent = trainingManager.bestFitness.toFixed(0);
    if (aliveLabel) aliveLabel.textContent = `${trainingManager.getAliveCount()} / ${trainingManager.config.populationSize}`;
    if (bestFitnessLabel) bestFitnessLabel.textContent = trainingManager.bestFitnessAllTime.toFixed(0);
    if (timerLabel) timerLabel.textContent = `${trainingManager.generationTimer.toFixed(1)}s / ${trainingManager.config.generationTimeLimit}s`;

    // Speedometer (only visible when following)
    if (cameraMode === 'follow') {
        const best = trainingManager.getBestAliveAgent();
        if (best && speedValue && speedNeedle) {
            const mphValue = Math.abs(best.lastSpeed * 2.23694);
            const mph = Math.round(mphValue);
            speedValue.textContent = mph.toString();
            const angle = -150 + (Math.min(mphValue, 180) / 180) * 300;
            speedNeedle.style.setProperty('--needle-rot', `${angle}deg`);
        }
    }
}

function drawFitnessGraph() {
    const canvas = document.getElementById('fitness-graph') as HTMLCanvasElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    if (fitnessHistory.length < 2) return;

    const max = Math.max(...fitnessHistory, 1);
    const step = W / Math.max(fitnessHistory.length - 1, 1);

    // Grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
        const y = (i / 4) * H;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
    }

    // Fitness line
    ctx.strokeStyle = '#3e6ae1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < fitnessHistory.length; i++) {
        const x = i * step;
        const y = H - (fitnessHistory[i] / max) * (H - 10);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Glow effect
    ctx.strokeStyle = 'rgba(62, 106, 225, 0.3)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let i = 0; i < fitnessHistory.length; i++) {
        const x = i * step;
        const y = H - (fitnessHistory[i] / max) * (H - 10);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.stroke();
}
