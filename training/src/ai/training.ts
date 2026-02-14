/**
 * Training Manager — Genetic Algorithm / Neuroevolution
 * 
 * Manages a population of neural-network-driven cars.
 * Each car has its own physics body + vehicle controller + sensor system.
 * Evaluates fitness, performs selection/crossover/mutation between generations.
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
    networkShape: number[];     // e.g. [9, 8, 4, 2]
}

export const DEFAULT_CONFIG: TrainingConfig = {
    populationSize: 30,
    mutationRate: 0.3,
    mutationAmount: 0.15,
    eliteCount: 3,
    generationTimeLimit: 25,
    networkShape: [9, 8, 4, 2] // 9 inputs -> 8 hidden -> 4 hidden -> 2 outputs
};

// Road constants matching the level
const LANE_POSITIONS = [2, 6]; // Right-side lanes only (left = oncoming)
const ROAD_LEFT_EDGE = -8;
const ROAD_RIGHT_EDGE = 8;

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
    stuckTime: number;
    lastSpeed: number;
    sensorReading: SensorReading | null;
    wheelRotations: number[];
    accelerateForce: number;
    steeringValue: number;
    spawnLane: number;
    rayGroup: THREE.Group; // For visualizing sensor rays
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

        for (let i = 0; i < this.config.populationSize; i++) {
            let brain: NeuralNetwork;

            if (this.generation === 1) {
                // First generation: fully random brains
                brain = new NeuralNetwork(this.config.networkShape);
            } else if (this.bestBrain) {
                if (i < this.config.eliteCount && this.bestBrain) {
                    // Elite: clone the best brain without mutation
                    brain = NeuralNetwork.clone(this.bestBrain);
                } else {
                    // Mutated offspring of the best brain
                    brain = NeuralNetwork.clone(this.bestBrain);
                    NeuralNetwork.mutate(brain, this.config.mutationAmount);
                }
            } else {
                brain = new NeuralNetwork(this.config.networkShape);
            }

            const agent = this.createAgent(i, brain);
            agents.push(agent);
        }

        this.agents = agents;
    }

    /**
     * Create a single agent car with physics.
     */
    private createAgent(index: number, brain: NeuralNetwork): AgentCar {
        if (!this.scene || !this.physics) throw new Error('Not initialized');

        const id = this.nextId++;

        // Spawn in right-side lanes, staggered along Z
        const laneIdx = index % LANE_POSITIONS.length;
        const laneX = LANE_POSITIONS[laneIdx];
        const row = Math.floor(index / LANE_POSITIONS.length);
        const zOffset = -(row * 12); // Stagger cars 12m apart along Z

        // Create physics box (same as player car proxy)
        const geometry = new THREE.BoxGeometry(2, 0.6, 4.2);
        const hue = (index / this.config.populationSize) * 0.7; // Rainbow colors
        const color = new THREE.Color().setHSL(hue, 0.8, 0.5);
        const material = new THREE.MeshStandardMaterial({
            color,
            transparent: true,
            opacity: 0.7
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true;
        mesh.position.set(laneX, 0.5, zOffset);
        this.scene.add(mesh);

        // Physics
        this.physics.addMesh(mesh, 1500, 0.5, 0.1, 0.5);
        const physicsBody = mesh.userData.physics.body;

        // Vehicle controller (same params as player car)
        const vehicleController = this.physics.world.createVehicleController(physicsBody);

        const wheels: THREE.Object3D[] = [];
        const wheelPositions = [
            { x: -0.9, y: 0.0, z: -1.15 },
            { x: 0.9, y: 0.0, z: -1.15 },
            { x: -0.9, y: 0.0, z: 1.50 },
            { x: 0.9, y: 0.0, z: 1.50 }
        ];

        wheelPositions.forEach((pos, idx) => {
            const wheelRadius = 0.4;
            const suspensionRestLength = 0.3;
            const wheelDirection = { x: 0, y: -1, z: 0 };
            const wheelAxle = { x: -1, y: 0, z: 0 };

            vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
            vehicleController.setWheelSuspensionStiffness(idx, 30.0);
            vehicleController.setWheelFrictionSlip(idx, 1000.0);
            // Front wheels steer (z < 0)
            vehicleController.setWheelSteering(idx, pos.z < 0);

            const wheel = new THREE.Object3D();
            wheel.position.set(pos.x, pos.y, pos.z);
            wheels.push(wheel);
            mesh.add(wheel);

            // Small visual cylinder for wheel
            const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.3, 8);
            wheelGeo.rotateZ(Math.PI * 0.5);
            const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111 });
            const wheelMesh = new THREE.Mesh(wheelGeo, wheelMat);
            wheel.add(wheelMesh);
        });

        // Sensor system
        const sensor = new Sensor(7, 40, Math.PI * 0.6);

        // Ray visualization group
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
            stuckTime: 0,
            lastSpeed: 0,
            sensorReading: null,
            wheelRotations: [0, 0, 0, 0],
            accelerateForce: 0,
            steeringValue: 0,
            spawnLane: laneIdx,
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

        // End generation if all dead or time limit reached
        if (aliveAgents.length === 0 || this.generationTimer > this.config.generationTimeLimit) {
            this.endGeneration();
            return;
        }

        // Collect obstacle meshes (AI traffic)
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

        // Update mesh position from physics
        agent.mesh.position.set(pos.x, pos.y, pos.z);
        agent.mesh.quaternion.set(rot.x, rot.y, rot.z, rot.w);

        // Calculate heading from quaternion
        const forward = new THREE.Vector3(0, 0, -1);
        forward.applyQuaternion(agent.mesh.quaternion);
        const heading = Math.atan2(-forward.x, -forward.z);

        // Speed (signed along forward direction)
        const velocity = new THREE.Vector3(linvel.x, linvel.y, linvel.z);
        const fwdDir = new THREE.Vector3(0, 0, 1).applyQuaternion(agent.mesh.quaternion);
        const speed = velocity.dot(fwdDir);
        agent.lastSpeed = speed;

        // ========== SENSE ==========
        const sensorReading = agent.sensor.cast(
            agent.mesh.position,
            heading,
            obstacles,
            { leftEdge: ROAD_LEFT_EDGE, rightEdge: ROAD_RIGHT_EDGE }
        );
        agent.sensorReading = sensorReading;

        // Visualize rays
        this.updateRayVisualization(agent, sensorReading);

        // ========== THINK ==========
        // Inputs: 7 ray distances + speed (normalized) + lane position (normalized)
        const normalizedSpeed = Math.max(0, Math.min(1, Math.abs(speed) / 30));
        const normalizedLanePos = (pos.x - 0) / ROAD_RIGHT_EDGE; // -1 to 1

        const inputs = [
            ...sensorReading.distances,  // 7 values
            normalizedSpeed,              // 1 value
            normalizedLanePos             // 1 value
        ];

        const outputs = NeuralNetwork.feedForward(inputs, agent.brain);
        // outputs[0] = steering (-1 to 1)
        // outputs[1] = acceleration/brake (-1 to 1)

        // ========== ACT ==========
        this.applyControls(agent, outputs[0], outputs[1], dt);

        // ========== EVALUATE ==========
        agent.timeSurvived += dt;

        // Distance traveled (negative Z = forward in this sim)
        const deltaZ = agent.lastZ - pos.z;
        if (deltaZ > 0) {
            agent.distanceTraveled += deltaZ;
        }
        agent.lastZ = pos.z;

        // Wrong way detection: on right side lanes, traffic moves in -Z.
        // If car is moving +Z significantly, it's going wrong way.
        if (linvel.z > 3) {
            agent.wrongWayTime += dt;
        }

        // Stuck detection
        if (Math.abs(speed) < 0.5) {
            agent.stuckTime += dt;
        } else {
            agent.stuckTime = Math.max(0, agent.stuckTime - dt * 2);
        }

        // Kill conditions
        const offRoad = pos.x < ROAD_LEFT_EDGE - 2 || pos.x > ROAD_RIGHT_EDGE + 2;
        const flipped = pos.y < -1 || pos.y > 4;
        const stuck = agent.stuckTime > 5;
        const wrongWay = agent.wrongWayTime > 3;
        const tooFarBack = pos.z > 50; // Went backwards too far

        if (offRoad || flipped || stuck || wrongWay || tooFarBack) {
            agent.alive = false;
            agent.mesh.visible = false;
            this.clearRayVisualization(agent);
        }

        // Fitness calculation (ongoing)
        agent.fitness = this.calculateFitness(agent);
    }

    /**
     * Apply neural network outputs to the vehicle controller.
     * This mirrors the player's updateCarControl() logic exactly.
     */
    private applyControls(agent: AgentCar, steerOutput: number, accelOutput: number, dt: number): void {
        const vc = agent.vehicleController;
        const body = agent.physicsBody;

        // Acceleration: map output to engine force
        const accelStep = 40;
        const maxForce = 2000;

        if (accelOutput > 0.1) {
            // Accelerate forward (negative direction matches player car convention)
            agent.accelerateForce = Math.max(-maxForce, agent.accelerateForce - accelStep * accelOutput);
        } else if (accelOutput < -0.3) {
            // Brake
            agent.accelerateForce = Math.min(maxForce, agent.accelerateForce + accelStep * Math.abs(accelOutput));
        } else {
            // Coast — let engine brake reduce speed
            if (body.isSleeping && body.isSleeping()) body.wakeUp();
        }

        for (let i = 0; i < 4; i++) {
            vc.setWheelEngineForce(i, agent.accelerateForce);
        }

        // Steering
        const steerRate = 1.5;
        const steerTarget = steerOutput;

        if (Math.abs(steerTarget) > 0.05) {
            agent.steeringValue += steerTarget * steerRate * dt;
        } else {
            if (agent.steeringValue > 0) agent.steeringValue = Math.max(0, agent.steeringValue - steerRate * 1.5 * dt);
            else if (agent.steeringValue < 0) agent.steeringValue = Math.min(0, agent.steeringValue + steerRate * 1.5 * dt);
        }
        agent.steeringValue = Math.max(-1, Math.min(1, agent.steeringValue));

        const linvel = body.linvel();
        const speed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);

        const baseSteerAngle = Math.PI / 4;
        const dynamicSteerAngle = baseSteerAngle * Math.max(0.15, 1.0 - (speed / 60));
        const steering = dynamicSteerAngle * agent.steeringValue;

        vc.setWheelSteering(0, steering);
        vc.setWheelSteering(1, steering);

        // Speed limiting (same as player)
        const steerIntensity = Math.abs(steering) / baseSteerAngle;
        const baseMaxSpeed = 70;
        const finalMaxSpeed = baseMaxSpeed * (1.0 - steerIntensity * 0.4);

        if (speed > finalMaxSpeed) {
            const factor = finalMaxSpeed / speed;
            body.setLinvel({ x: linvel.x * factor, y: linvel.y * factor, z: linvel.z * factor }, true);
        }

        // Auto brake when coasting
        let brakePower = 0;
        if (Math.abs(accelOutput) < 0.1 && speed > 0.1) {
            brakePower = 5;
        }
        if (accelOutput < -0.3) {
            brakePower = 50 * Math.abs(accelOutput);
        }
        for (let i = 0; i < 4; i++) {
            vc.setWheelBrake(i, brakePower);
        }

        // Update vehicle controller
        vc.updateVehicle(dt);
    }

    /**
     * Calculate fitness for an agent.
     */
    private calculateFitness(agent: AgentCar): number {
        let fitness = 0;

        // Primary: distance traveled forward
        fitness += agent.distanceTraveled * 2.0;

        // Secondary: reward speed
        fitness += agent.timeSurvived * Math.max(0, agent.lastSpeed) * 0.1;

        // Survival bonus
        fitness += agent.timeSurvived * 0.5;

        // Penalty: wrong way
        fitness -= agent.wrongWayTime * 50;

        // Penalty: being in left (oncoming) lanes
        const pos = agent.physicsBody?.isValid() ? agent.physicsBody.translation() : null;
        if (pos && pos.x < 0) {
            fitness -= 30;
        }

        return Math.max(0, fitness);
    }

    /**
     * End current generation, select best, breed next generation.
     */
    private endGeneration(): void {
        // Sort by fitness (descending)
        this.agents.sort((a, b) => b.fitness - a.fitness);

        const best = this.agents[0];
        this.bestFitness = best.fitness;
        this.bestBrain = NeuralNetwork.clone(best.brain);

        if (this.bestFitness > this.bestFitnessAllTime) {
            this.bestFitnessAllTime = this.bestFitness;
            this.bestBrainAllTime = NeuralNetwork.clone(best.brain);
        }

        console.log(`Gen ${this.generation} | Best: ${this.bestFitness.toFixed(1)} | All-Time: ${this.bestFitnessAllTime.toFixed(1)}`);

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
                } catch (e) {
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

        // Clear old rays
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
