/**
 * Training Manager — Genetic Algorithm / Neuroevolution
 * 
 * Manages a population of neural-network-driven cars.
 * Each car has its own Rapier vehicle controller + sensor system.
 * Evaluates fitness, performs selection/crossover/mutation between generations.
 * 
 * PHYSICS: Uses the exact same Rapier `createVehicleController` as the player car
 * in the main game — same wheel positions, suspension, friction, steering dynamics,
 * engine force model, speed limiting, and auto-braking.
 * 
 * SENSOR INPUTS (13 total):
 *   [0..6]  - 7 raycast distances (obstacles + road boundaries)
 *   [7]     - normalized forward speed  
 *   [8]     - normalized lateral position on road (-1=left edge, +1=right edge)
 *   [9]     - closest traffic ahead distance (normalized, 0=close, 1=far/none)
 *   [10]    - left lane clear?  (0=blocked, 1=clear)
 *   [11]    - right lane clear? (0=blocked, 1=clear)
 *   [12]    - closest traffic behind distance (normalized, 0=close, 1=far/none)
 * 
 * OUTPUTS (3 total):
 *   [0] - steering      (-1 = full left, +1 = full right)
 *   [1] - accel/brake   (-1 = full brake, +1 = full accel)
 *   [2] - lane change intent (< -0.3 = want left, > 0.3 = want right, else stay)
 */
import * as THREE from 'three';
import { NeuralNetwork } from './network';
import { Sensor } from './sensor';
import type { SensorReading } from './sensor';

export interface TrainingConfig {
    populationSize: number;
    mutationRate: number;
    mutationAmount: number;
    eliteCount: number;
    generationTimeLimit: number; // seconds
    networkShape: number[];     // e.g. [12, 10, 6, 3]
}

export const DEFAULT_CONFIG: TrainingConfig = {
    populationSize: 50,
    mutationRate: 0.4,
    mutationAmount: 0.2,
    eliteCount: 5,
    generationTimeLimit: 30,
    networkShape: [13, 10, 6, 3]
};

// Road constants matching the fixed level
const LANE_POSITIONS_RIGHT = [2, 6];   // Right-side lanes (our traffic direction: -Z)
// Left-side lanes (oncoming direction: +Z) — indices 0,1 in ALL_LANE_POSITIONS
const ALL_LANE_POSITIONS = [-6, -2, 2, 6];
const ROAD_LEFT_EDGE = -8;
const ROAD_RIGHT_EDGE = 8;
const RIGHT_LANE_CENTER_MIN = 0;  // The divider between oncoming and our lanes
const LANE_WIDTH = 4;

export interface AgentCar {
    id: number;
    mesh: THREE.Mesh;
    physicsBody: any;
    vehicleController: any;
    wheels: THREE.Object3D[];
    brain: NeuralNetwork;
    sensor: Sensor;
    fitness: number;
    alive: boolean;
    distanceTraveled: number;
    lastZ: number;
    timeSurvived: number;
    wrongWayTime: number;
    wrongLaneTime: number;
    stuckTime: number;
    lastSpeed: number;
    avgSpeed: number;
    speedSamples: number;
    sensorReading: SensorReading | null;
    wheelRotations: number[];
    accelerateForce: number;
    steeringValue: number;
    spawnLane: number;
    currentLane: number;        // which lane index (0-3) the car is in
    laneDeviationAccum: number; // accumulated lateral deviation from lane center
    crashCount: number;         // how many times sensor detected imminent collision
    overtakeCount: number;      // successful overtakes (passed traffic while staying in valid lane)
    smoothSteeringAccum: number; // penalize jerky steering
    lastSteering: number;
    laneChangeIntent: number;   // current lane change output value
    rayGroup: THREE.Group;
}

export class TrainingManager {
    config: TrainingConfig;
    agents: AgentCar[] = [];
    generation: number = 1;
    generationTimer: number = 0;
    bestFitness: number = 0;
    bestFitnessAllTime: number = 0;
    bestBrain: NeuralNetwork | null = null;
    bestBrainAllTime: NeuralNetwork | null = null;
    isTraining: boolean = false;
    trafficMeshes: THREE.Mesh[] = [];
    onGenerationEnd: ((gen: number, bestFitness: number) => void) | null = null;
    showSensorRays: boolean = true;

    private scene: THREE.Scene | null = null;
    private physics: any = null;
    private nextId = 0;

    constructor(config: Partial<TrainingConfig> = {}) {
        this.config = { ...DEFAULT_CONFIG, ...config };
    }

    /**
     * Initialize the first generation.
     */
    initialize(scene: THREE.Scene, physics: any): void {
        this.scene = scene;
        this.physics = physics;
        this.isTraining = true;
        this.spawnGeneration();
    }

    /**
     * Spawn a full generation of agents.
     */
    private spawnGeneration(): void {
        if (!this.scene || !this.physics) return;

        // Clean up previous generation
        this.despawnAll();

        this.generationTimer = 0;
        const agents: AgentCar[] = [];

        // Collect top parents from previous generation for tournament selection
        const topBrains: NeuralNetwork[] = [];
        if (this.generation > 1) {
            // Use top 5 brains (or bestBrainAllTime + bestBrain)
            const sorted = [...this.agents].sort((a, b) => b.fitness - a.fitness);
            const topCount = Math.min(5, sorted.length);
            for (let t = 0; t < topCount; t++) {
                topBrains.push(NeuralNetwork.clone(sorted[t].brain));
            }
            if (this.bestBrainAllTime && topBrains.length > 0) {
                topBrains[0] = NeuralNetwork.clone(this.bestBrainAllTime);
            }
        }

        for (let i = 0; i < this.config.populationSize; i++) {
            let brain: NeuralNetwork;

            if (this.generation === 1 || topBrains.length === 0) {
                brain = new NeuralNetwork(this.config.networkShape);
            } else if (i < this.config.eliteCount) {
                // Elite: exact clones of best brains
                brain = NeuralNetwork.clone(topBrains[i % topBrains.length]);
            } else {
                // Tournament: pick random parent from top brains, then mutate
                const parent = topBrains[Math.floor(Math.random() * topBrains.length)];
                brain = NeuralNetwork.clone(parent);
                NeuralNetwork.mutate(brain, this.config.mutationAmount);
            }

            const agent = this.createAgent(i, brain);
            agents.push(agent);
        }

        this.agents = agents;
    }

    /**
     * Create a single agent car with full Rapier vehicle controller.
     * Uses the EXACT same physics setup as the player car in the main game.
     */
    private createAgent(index: number, brain: NeuralNetwork): AgentCar {
        if (!this.scene || !this.physics) throw new Error('Not initialized');

        const id = this.nextId++;

        // Spawn in right-side lanes only, staggered along Z
        const laneIdx = index % LANE_POSITIONS_RIGHT.length;
        const laneX = LANE_POSITIONS_RIGHT[laneIdx];
        const row = Math.floor(index / LANE_POSITIONS_RIGHT.length);
        const zOffset = -(30 + row * 12);

        // Physics proxy mesh (same dimensions as player car)
        const geometry = new THREE.BoxGeometry(2, 0.6, 4.2);
        const hue = (index / this.config.populationSize) * 0.7;
        const color = new THREE.Color().setHSL(hue, 0.75, 0.45);
        const material = new THREE.MeshStandardMaterial({
            color,
            transparent: true,
            opacity: 0.7
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true;
        mesh.position.set(laneX, 0.5, zOffset);
        this.scene.add(mesh);

        // Add to physics world (mass: 1500kg — same as player car)
        this.physics.addMesh(mesh, 1500, 0.5, 0.1, 0.5);
        const physicsBody = mesh.userData.physics.body;

        // ====== RAPIER VEHICLE CONTROLLER ======
        // This is the exact same controller as the player car in main game
        const vehicleController = this.physics.world.createVehicleController(physicsBody);

        const wheels: THREE.Object3D[] = [];
        const wheelPositions = [
            { x: -0.9, y: 0.0, z: -1.15 },  // Front-left
            { x: 0.9, y: 0.0, z: -1.15 },   // Front-right
            { x: -0.9, y: 0.0, z: 1.50 },   // Rear-left
            { x: 0.9, y: 0.0, z: 1.50 }     // Rear-right
        ];

        wheelPositions.forEach((pos, idx) => {
            const wheelRadius = 0.4;
            const suspensionRestLength = 0.3;
            const wheelDirection = { x: 0, y: -1, z: 0 };
            const wheelAxle = { x: -1, y: 0, z: 0 };

            vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
            vehicleController.setWheelSuspensionStiffness(idx, 30.0);
            vehicleController.setWheelFrictionSlip(idx, 1000.0);

            const wheel = new THREE.Object3D();
            wheel.position.set(pos.x, pos.y, pos.z);
            wheels.push(wheel);
            mesh.add(wheel);

            // Visual wheel cylinder
            const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.3, 8);
            wheelGeo.rotateZ(Math.PI * 0.5);
            const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111 });
            const wheelMesh = new THREE.Mesh(wheelGeo, wheelMat);
            wheel.add(wheelMesh);
        });

        // Sensor: 7 rays, 40m range, 108° spread
        const sensor = new Sensor(7, 40, Math.PI * 0.6);

        const rayGroup = new THREE.Group();
        this.scene.add(rayGroup);

        return {
            id,
            mesh,
            physicsBody,
            vehicleController,
            wheels,
            brain,
            sensor,
            fitness: 0,
            alive: true,
            distanceTraveled: 0,
            lastZ: zOffset,
            timeSurvived: 0,
            wrongWayTime: 0,
            wrongLaneTime: 0,
            stuckTime: 0,
            lastSpeed: 0,
            avgSpeed: 0,
            speedSamples: 0,
            sensorReading: null,
            wheelRotations: [0, 0, 0, 0],
            accelerateForce: 0,
            steeringValue: 0,
            spawnLane: laneIdx,
            currentLane: laneIdx + 2,  // Map to ALL_LANE_POSITIONS index (right lanes = 2,3)
            laneDeviationAccum: 0,
            crashCount: 0,
            overtakeCount: 0,
            smoothSteeringAccum: 0,
            lastSteering: 0,
            laneChangeIntent: 0,
            rayGroup
        };
    }

    /**
     * Main update tick — called every frame.
     */
    update(dt: number): void {
        if (!this.isTraining || !this.scene || !this.physics) return;

        this.generationTimer += dt;

        const aliveAgents = this.agents.filter(a => a.alive);

        if (aliveAgents.length === 0 || this.generationTimer > this.config.generationTimeLimit) {
            this.endGeneration();
            return;
        }

        const obstacles = this.trafficMeshes;

        for (const agent of this.agents) {
            if (!agent.alive) {
                agent.mesh.visible = false;
                continue;
            }

            this.updateAgent(agent, dt, obstacles);
        }
    }

    /**
     * Update a single agent: sense → think → act → evaluate.
     */
    private updateAgent(agent: AgentCar, dt: number, obstacles: THREE.Mesh[]): void {
        if (!agent.physicsBody || !agent.physicsBody.isValid()) {
            agent.alive = false;
            return;
        }

        const pos = agent.physicsBody.translation();
        const rot = agent.physicsBody.rotation();
        const linvel = agent.physicsBody.linvel();

        // Sync mesh from physics
        agent.mesh.position.set(pos.x, pos.y, pos.z);
        agent.mesh.quaternion.set(rot.x, rot.y, rot.z, rot.w);

        // Heading from quaternion
        const forward = new THREE.Vector3(0, 0, -1);
        forward.applyQuaternion(agent.mesh.quaternion);
        const heading = Math.atan2(-forward.x, -forward.z);

        // Speed (signed along forward direction — positive = moving forward in -Z)
        const velocity = new THREE.Vector3(linvel.x, linvel.y, linvel.z);
        const fwdDir = new THREE.Vector3(0, 0, 1).applyQuaternion(agent.mesh.quaternion);
        const speed = velocity.dot(fwdDir);
        agent.lastSpeed = speed;

        // Track average speed
        agent.speedSamples++;
        agent.avgSpeed += (Math.max(0, speed) - agent.avgSpeed) / agent.speedSamples;

        // ========== SENSE ==========
        // Basic raycast sensors
        const sensorReading = agent.sensor.cast(
            agent.mesh.position,
            heading,
            obstacles,
            { leftEdge: ROAD_LEFT_EDGE, rightEdge: ROAD_RIGHT_EDGE }
        );
        agent.sensorReading = sensorReading;

        // Advanced traffic awareness
        const trafficAwareness = this.getTrafficAwareness(pos, obstacles);

        // Visualize rays
        this.updateRayVisualization(agent, sensorReading);

        // ========== THINK ==========
        const normalizedSpeed = Math.max(0, Math.min(1, Math.abs(speed) / 30));
        const normalizedLanePos = (pos.x - 0) / ROAD_RIGHT_EDGE; // -1 to 1

        const inputs = [
            ...sensorReading.distances,        // [0..6]  7 raycast distances
            normalizedSpeed,                    // [7]     speed
            normalizedLanePos,                  // [8]     lateral position
            trafficAwareness.aheadDist,         // [9]     closest traffic ahead (0=close, 1=far)
            trafficAwareness.leftClear,         // [10]    left lane clear (0=no, 1=yes)
            trafficAwareness.rightClear,        // [11]    right lane clear (0=no, 1=yes)
            trafficAwareness.rearDist           // [12]    closest traffic behind (0=close, 1=far)
        ];

        const outputs = NeuralNetwork.feedForward(inputs, agent.brain);
        // outputs[0] = steering      (-1 to 1)
        // outputs[1] = accel/brake   (-1 to 1)
        // outputs[2] = lane change intent

        agent.laneChangeIntent = outputs[2];

        // ========== ACT ==========
        this.applyControls(agent, outputs[0], outputs[1], outputs[2], dt);

        // ========== EVALUATE ==========
        agent.timeSurvived += dt;

        // Distance traveled forward (negative Z = forward)
        const deltaZ = agent.lastZ - pos.z;
        if (deltaZ > 0) {
            agent.distanceTraveled += deltaZ;
        }
        agent.lastZ = pos.z;

        // Current lane detection
        agent.currentLane = this.detectLane(pos.x);

        // Lane deviation from center
        const laneCenter = ALL_LANE_POSITIONS[agent.currentLane] ?? pos.x;
        const deviation = Math.abs(pos.x - laneCenter);
        agent.laneDeviationAccum += deviation * dt;

        // Wrong lane detection (in oncoming lanes = x < 0)
        if (pos.x < RIGHT_LANE_CENTER_MIN) {
            agent.wrongLaneTime += dt;
        }

        // Wrong way detection (moving +Z = against traffic in right lanes)
        if (linvel.z > 3) {
            agent.wrongWayTime += dt;
        }

        // Steering smoothness tracking
        const steerDelta = Math.abs(outputs[0] - agent.lastSteering);
        agent.smoothSteeringAccum += steerDelta;
        agent.lastSteering = outputs[0];

        // Collision detection via front sensors (only count transitions, not every frame)
        const frontSensorAvg = (sensorReading.distances[2] + sensorReading.distances[3] + sensorReading.distances[4]) / 3;
        const wasInDanger = (agent as any)._inDanger || false;
        const isInDanger = frontSensorAvg > 0.85;
        if (isInDanger && !wasInDanger) {
            agent.crashCount++; // Only count the moment of entering danger
        }
        (agent as any)._inDanger = isInDanger;

        // Overtake tracking: if agent is beside or just passed a traffic car while in a valid right lane
        for (const trafficMesh of obstacles) {
            const tPos = trafficMesh.position;
            const zDiff = pos.z - tPos.z;
            const xDiff = Math.abs(pos.x - tPos.x);
            // Agent just passed a traffic car (was behind, now ahead) and is in a different lane
            if (zDiff < -2 && zDiff > -8 && xDiff > 2 && xDiff < 6 && pos.x > 0) {
                agent.overtakeCount += dt * 0.1; // Gradual credit
            }
        }

        // Stuck detection
        if (Math.abs(speed) < 0.5) {
            agent.stuckTime += dt;
        } else {
            agent.stuckTime = Math.max(0, agent.stuckTime - dt * 2);
        }

        // ========== KILL CONDITIONS ==========
        const offRoad = pos.x < ROAD_LEFT_EDGE - 2 || pos.x > ROAD_RIGHT_EDGE + 2;
        const flipped = pos.y < -1 || pos.y > 4;
        const stuck = agent.stuckTime > 4;
        const wrongWayTooLong = agent.wrongWayTime > 2;
        const tooFarBack = pos.z > 50;
        const wrongLaneTooLong = agent.wrongLaneTime > 4;

        if (offRoad || flipped || stuck || wrongWayTooLong || tooFarBack || wrongLaneTooLong) {
            agent.alive = false;
            agent.mesh.visible = false;
            this.clearRayVisualization(agent);
        }

        // Fitness calculation (ongoing)
        agent.fitness = this.calculateFitness(agent);
    }

    /**
     * Detect which lane (0-3) the car is closest to.
     */
    private detectLane(x: number): number {
        let minDist = Infinity;
        let bestIdx = 2; // default to right lane
        for (let i = 0; i < ALL_LANE_POSITIONS.length; i++) {
            const d = Math.abs(x - ALL_LANE_POSITIONS[i]);
            if (d < minDist) {
                minDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    /**
     * Get traffic awareness: distance to nearest car ahead, and whether adjacent lanes are clear.
     * This gives the NN the information it needs to decide when to overtake.
     */
    private getTrafficAwareness(pos: { x: number; y: number; z: number }, obstacles: THREE.Mesh[]): {
        aheadDist: number;
        leftClear: number;
        rightClear: number;
        rearDist: number;
    } {
        const scanRange = 50;
        let closestAhead = scanRange;
        let closestBehind = scanRange;
        let leftClear = 1.0;
        let rightClear = 1.0;

        const currentLaneIdx = this.detectLane(pos.x);
        const currentLaneX = ALL_LANE_POSITIONS[currentLaneIdx];

        for (const mesh of obstacles) {
            const tPos = mesh.position;
            const dx = tPos.x - pos.x;
            const dz = pos.z - tPos.z; // positive = traffic ahead (-Z)

            // Traffic ahead (in -Z direction)
            if (dz > 0 && dz < scanRange) {
                if (Math.abs(dx) < 2.5) {
                    closestAhead = Math.min(closestAhead, dz);
                }

                const leftLaneX = currentLaneX - LANE_WIDTH;
                if (Math.abs(tPos.x - leftLaneX) < 2.5 && dz < 30) {
                    leftClear = 0.0;
                }

                const rightLaneX = currentLaneX + LANE_WIDTH;
                if (Math.abs(tPos.x - rightLaneX) < 2.5 && dz < 30) {
                    rightClear = 0.0;
                }
            }

            // Traffic behind (in +Z direction from agent)
            if (dz < 0 && Math.abs(dz) < scanRange) {
                if (Math.abs(dx) < 2.5) {
                    closestBehind = Math.min(closestBehind, Math.abs(dz));
                }
            }
        }

        // Don't allow lane change into oncoming lanes
        if (currentLaneIdx <= 1) {
            leftClear = 0.0;
        }
        if (currentLaneIdx === 2) {
            leftClear = 0.0;
        }
        if (currentLaneIdx >= 3) {
            rightClear = 0.0;
        }

        return {
            aheadDist: 1.0 - Math.min(1.0, closestAhead / scanRange),
            leftClear,
            rightClear,
            rearDist: 1.0 - Math.min(1.0, closestBehind / scanRange)
        };
    }

    /**
     * Apply neural network outputs to the Rapier vehicle controller.
     * This mirrors the player's updateCarControl() logic EXACTLY from the main game.
     */
    private applyControls(agent: AgentCar, steerOutput: number, accelOutput: number, laneChangeOutput: number, dt: number): void {
        const vc = agent.vehicleController;
        const body = agent.physicsBody;

        // Read front sensor proximity (higher = closer to obstacle)
        const frontProximity = agent.sensorReading
            ? (agent.sensorReading.distances[2] + agent.sensorReading.distances[3] + agent.sensorReading.distances[4]) / 3
            : 0;

        // === ENGINE FORCE ===
        const accelStep = 40;
        const maxForce = 2000;

        // If obstacle is close ahead, override accel to brake/reverse
        if (frontProximity > 0.6) {
            // Strong obstacle presence — apply braking force
            const brakeIntensity = (frontProximity - 0.6) / 0.4; // 0..1
            agent.accelerateForce = Math.min(maxForce * 0.3, agent.accelerateForce + accelStep * brakeIntensity * 2);

            // If very close and nearly stopped, allow slight reverse to create space
            const linvel = body.linvel();
            const speed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);
            if (frontProximity > 0.85 && speed < 2) {
                agent.accelerateForce = maxForce * 0.15; // Gentle reverse
            }
        } else if (accelOutput > 0.1) {
            // Normal acceleration
            agent.accelerateForce = Math.max(-maxForce, agent.accelerateForce - accelStep * accelOutput);
        } else if (accelOutput < -0.3) {
            // NN-requested braking
            agent.accelerateForce = Math.min(maxForce, agent.accelerateForce + accelStep * Math.abs(accelOutput));
        } else {
            // Coast
            if (body.isSleeping && body.isSleeping()) body.wakeUp();
        }

        for (let i = 0; i < 4; i++) {
            vc.setWheelEngineForce(i, agent.accelerateForce);
        }

        // === STEERING ===
        let effectiveSteer = steerOutput;

        // Lane change: slow down first, then steer
        if (Math.abs(laneChangeOutput) > 0.3) {
            const linvel = body.linvel();
            const speed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);

            // Only allow lane change steering when speed is manageable
            // At high speed, reduce lane change aggressiveness
            const speedFactor = Math.max(0.2, 1.0 - speed / 40);
            const laneChangeBias = laneChangeOutput * 0.4 * speedFactor;
            effectiveSteer = effectiveSteer * 0.5 + laneChangeBias * 0.5;

            // If obstacle ahead + lane changing, apply additional braking to slow down first
            if (frontProximity > 0.4 && speed > 8) {
                agent.accelerateForce = Math.min(agent.accelerateForce + accelStep * 0.5, maxForce * 0.2);
                for (let i = 0; i < 4; i++) {
                    vc.setWheelEngineForce(i, agent.accelerateForce);
                }
            }
        }

        // Steering dynamics (same as player car)
        const steerRate = 1.5;
        if (Math.abs(effectiveSteer) > 0.05) {
            agent.steeringValue += effectiveSteer * steerRate * dt;
        } else {
            if (agent.steeringValue > 0) agent.steeringValue = Math.max(0, agent.steeringValue - steerRate * 1.5 * dt);
            else if (agent.steeringValue < 0) agent.steeringValue = Math.min(0, agent.steeringValue + steerRate * 1.5 * dt);
        }
        agent.steeringValue = Math.max(-1, Math.min(1, agent.steeringValue));

        const linvel2 = body.linvel();
        const speed2 = Math.sqrt(linvel2.x * linvel2.x + linvel2.z * linvel2.z);

        // Dynamic steering angle (reduces at high speed — same as player)
        const baseSteerAngle = Math.PI / 4;
        const dynamicSteerAngle = baseSteerAngle * Math.max(0.15, 1.0 - (speed2 / 60));
        const steering = dynamicSteerAngle * agent.steeringValue;

        // Front wheels steer only (same as player)
        vc.setWheelSteering(0, steering);
        vc.setWheelSteering(1, steering);

        // === SPEED LIMITING ===
        const steerIntensity = Math.abs(steering) / baseSteerAngle;
        const baseMaxSpeed = 70;
        const finalMaxSpeed = baseMaxSpeed * (1.0 - steerIntensity * 0.4);

        if (speed2 > finalMaxSpeed) {
            const factor = finalMaxSpeed / speed2;
            body.setLinvel({ x: linvel2.x * factor, y: linvel2.y * factor, z: linvel2.z * factor }, true);
        }

        // === BRAKING ===
        let brakePower = 0;
        // Auto-brake when coasting (engine braking)
        if (Math.abs(accelOutput) < 0.1 && speed2 > 0.1) {
            brakePower = 5;
        }
        // NN-requested braking
        if (accelOutput < -0.3) {
            brakePower = 50 * Math.abs(accelOutput);
        }
        // Obstacle-reactive braking (overrides if stronger)
        if (frontProximity > 0.5) {
            const obstacleBrake = (frontProximity - 0.5) * 120; // Up to 60 brake force
            brakePower = Math.max(brakePower, obstacleBrake);
        }
        for (let i = 0; i < 4; i++) {
            vc.setWheelBrake(i, brakePower);
        }

        // Update vehicle controller physics step
        vc.updateVehicle(dt);
    }

    /**
     * Comprehensive fitness function.
     * 
     * Rewards:
     *   - Distance traveled forward (primary)
     *   - Maintaining good speed
     *   - Staying centered in lane
     *   - Smooth steering (no jerking)
     *   - Successful overtakes
     *   - Survival time
     * 
     * Penalties:
     *   - Being in oncoming (wrong) lanes
     *   - Going the wrong direction
     *   - Lane deviation (not centered)
     *   - Collisions / near-misses
     *   - Jerky steering
     */
    private calculateFitness(agent: AgentCar): number {
        let fitness = 0;

        // ====== PRIMARY: distance is king ======
        fitness += agent.distanceTraveled * 5.0;

        // Speed bonus (reward maintaining decent speed)
        if (agent.avgSpeed > 5) {
            fitness += agent.avgSpeed * 2.0;
        }

        // Survival bonus (mild)
        fitness += agent.timeSurvived * 1.0;

        // Overtake reward
        fitness += agent.overtakeCount * 30;

        // ====== PENALTIES (proportional, not crushing) ======

        // Wrong lane / wrong way
        fitness -= agent.wrongLaneTime * 15;
        fitness -= agent.wrongWayTime * 25;

        // Crashes (per-event, not per-frame now)
        fitness -= agent.crashCount * 10;

        // Lane deviation (mild — don't over-penalize early exploration)
        fitness -= agent.laneDeviationAccum * 0.2;

        // Jerky steering penalty
        const avgJerk = agent.smoothSteeringAccum / Math.max(1, agent.speedSamples);
        fitness -= avgJerk * 2;

        return Math.max(0, fitness);
    }

    /**
     * End current generation, select best, breed next generation.
     */
    private endGeneration(): void {
        this.agents.sort((a, b) => b.fitness - a.fitness);

        const best = this.agents[0];
        this.bestFitness = best.fitness;
        this.bestBrain = NeuralNetwork.clone(best.brain);

        if (this.bestFitness > this.bestFitnessAllTime) {
            this.bestFitnessAllTime = this.bestFitness;
            this.bestBrainAllTime = NeuralNetwork.clone(best.brain);
        }

        console.log(
            `Gen ${this.generation} | Best: ${this.bestFitness.toFixed(1)} | All-Time: ${this.bestFitnessAllTime.toFixed(1)} | ` +
            `Dist: ${best.distanceTraveled.toFixed(0)}m | AvgSpd: ${best.avgSpeed.toFixed(1)} | ` +
            `LaneDev: ${best.laneDeviationAccum.toFixed(1)} | Overtakes: ${best.overtakeCount.toFixed(1)}`
        );

        if (this.onGenerationEnd) {
            this.onGenerationEnd(this.generation, this.bestFitness);
        }

        this.generation++;
        this.spawnGeneration();
    }

    /**
     * Remove all agents from scene and physics.
     */
    despawnAll(): void {
        for (const agent of this.agents) {
            this.clearRayVisualization(agent);
            if (this.scene) this.scene.remove(agent.rayGroup);
            if (this.scene) this.scene.remove(agent.mesh);
            if (agent.mesh.geometry) agent.mesh.geometry.dispose();
            if (agent.mesh.material) {
                const mat = agent.mesh.material as THREE.Material;
                mat.dispose();
            }
            if (agent.physicsBody) {
                try {
                    this.physics.world.removeRigidBody(agent.physicsBody);
                } catch (_e) {
                    // Already removed
                }
            }
        }
        this.agents = [];
    }

    /**
     * Get the currently best-performing alive agent.
     */
    getBestAliveAgent(): AgentCar | null {
        const alive = this.agents.filter(a => a.alive);
        if (alive.length === 0) return null;
        return alive.reduce((best, a) => a.fitness > best.fitness ? a : best, alive[0]);
    }

    /**
     * Get meshes of all alive agents (for traffic collision avoidance).
     */
    getAliveMeshes(): THREE.Mesh[] {
        return this.agents.filter(a => a.alive).map(a => a.mesh);
    }

    /**
     * Get alive count.
     */
    getAliveCount(): number {
        return this.agents.filter(a => a.alive).length;
    }

    /**
     * Export the best brain as JSON string.
     */
    exportBestBrain(): string | null {
        const brain = this.bestBrainAllTime || this.bestBrain;
        if (!brain) return null;
        return NeuralNetwork.serialize(brain);
    }

    /**
     * Import a brain from JSON.
     */
    importBrain(json: string): void {
        this.bestBrain = NeuralNetwork.deserialize(json);
        this.bestBrainAllTime = NeuralNetwork.clone(this.bestBrain);
    }

    // ========== RAY VISUALIZATION ==========

    private rayLineMaterial = new THREE.LineBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.4 });
    private rayHitMaterial = new THREE.LineBasicMaterial({ color: 0xff0000, transparent: true, opacity: 0.6 });

    private updateRayVisualization(agent: AgentCar, reading: SensorReading): void {
        if (!this.showSensorRays) {
            this.clearRayVisualization(agent);
            return;
        }

        while (agent.rayGroup.children.length > 0) {
            const child = agent.rayGroup.children[0] as THREE.Line;
            child.geometry.dispose();
            agent.rayGroup.remove(child);
        }

        for (const seg of reading.raySegments) {
            const points = [seg.start, seg.end];
            const geometry = new THREE.BufferGeometry().setFromPoints(points);
            const material = seg.hit ? this.rayHitMaterial : this.rayLineMaterial;
            const line = new THREE.Line(geometry, material);
            agent.rayGroup.add(line);
        }
    }

    private clearRayVisualization(agent: AgentCar): void {
        while (agent.rayGroup.children.length > 0) {
            const child = agent.rayGroup.children[0] as THREE.Line;
            if (child.geometry) child.geometry.dispose();
            agent.rayGroup.remove(child);
        }
    }
}
