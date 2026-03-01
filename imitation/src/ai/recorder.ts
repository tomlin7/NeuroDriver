/**
 * DataRecorder — Captures human driving data for imitation learning.
 * 
 * Records sensor inputs and player control outputs each frame.
 * Data can be downloaded as JSON for offline training.
 */
import * as THREE from 'three';
import { Sensor } from './sensor';
import type { SensorReading } from './sensor';

export interface RecordedSample {
    inputs: number[];   // 13 sensor inputs (matching training NN)
    targets: number[];  // 3 control outputs (steering, accel, laneChange)
}

const ALL_LANE_POSITIONS = [-6, -2, 2, 6];
const LANE_WIDTH = 4;
const ROAD_RIGHT_EDGE = 8;

export class DataRecorder {
    private samples: RecordedSample[] = [];
    private _isRecording = false;
    private sensor: Sensor;
    private frameSkip = 0;  // Only record every 3rd frame to avoid redundancy

    constructor() {
        // Same sensor config as training: 7 rays, 40m range, 108° spread
        this.sensor = new Sensor(7, 40, Math.PI * 0.6);
    }

    get isRecording(): boolean { return this._isRecording; }
    get sampleCount(): number { return this.samples.length; }

    toggleRecording(): boolean {
        this._isRecording = !this._isRecording;
        if (this._isRecording) {
            console.log('[Recorder] Started recording');
        } else {
            console.log(`[Recorder] Stopped recording. ${this.samples.length} samples collected.`);
        }
        return this._isRecording;
    }

    /**
     * Record one frame of driving data.
     * 
     * @param carPos      - Player car world position
     * @param carHeading  - Player car heading angle (radians around Y)
     * @param carSpeed    - Player car forward speed (m/s, signed)
     * @param steering    - Current steering value (-1 to 1)
     * @param accelForce  - Current engine force (-2000 to 2000)
     * @param trafficMeshes - Array of traffic car meshes for sensing
     * @param wallMeshes  - Array of wall/boundary meshes
     */
    recordFrame(
        carPos: THREE.Vector3,
        carHeading: number,
        carSpeed: number,
        steering: number,
        accelForce: number,
        trafficMeshes: THREE.Mesh[],
        wallMeshes: THREE.Mesh[] = []
    ): void {
        if (!this._isRecording) return;

        // Only record every 3rd frame (60fps → 20 samples/sec)
        this.frameSkip++;
        if (this.frameSkip < 3) return;
        this.frameSkip = 0;

        // Skip if car is barely moving (avoid recording idle data)
        if (Math.abs(carSpeed) < 0.5) return;

        // ====== INPUTS (13 total) ======
        const obstacles = [...trafficMeshes, ...wallMeshes];
        const sensorReading = this.sensor.cast(
            carPos,
            carHeading,
            obstacles,
            { leftEdge: -ROAD_RIGHT_EDGE, rightEdge: ROAD_RIGHT_EDGE }
        );

        const normalizedSpeed = Math.max(0, Math.min(1, Math.abs(carSpeed) / 30));
        const normalizedLanePos = carPos.x / ROAD_RIGHT_EDGE; // -1 to 1

        // Traffic awareness (same as training)
        const traffic = this.getTrafficAwareness(carPos, trafficMeshes);

        const inputs = [
            ...sensorReading.distances,     // [0..6]  7 raycast distances
            normalizedSpeed,                 // [7]     speed
            normalizedLanePos,               // [8]     lateral position
            traffic.aheadDist,               // [9]     closest traffic ahead
            traffic.leftClear,               // [10]    left lane clear
            traffic.rightClear,              // [11]    right lane clear
            traffic.rearDist                 // [12]    closest traffic behind
        ];

        // ====== TARGETS (3 total) ======
        const normalizedAccel = Math.max(-1, Math.min(1, accelForce / 2000));

        const targets = [
            steering,          // [0] steering (-1 to 1)
            normalizedAccel,   // [1] accel/brake (-1 to 1)
            0                  // [2] lane change intent (0 = no signal from human)
        ];

        this.samples.push({ inputs, targets });
    }

    /**
     * Get sensor reading (for visualization)
     */
    getSensorReading(
        carPos: THREE.Vector3,
        carHeading: number,
        trafficMeshes: THREE.Mesh[],
        wallMeshes: THREE.Mesh[] = []
    ): SensorReading {
        const obstacles = [...trafficMeshes, ...wallMeshes];
        return this.sensor.cast(
            carPos, carHeading, obstacles,
            { leftEdge: -ROAD_RIGHT_EDGE, rightEdge: ROAD_RIGHT_EDGE }
        );
    }

    /**
     * Traffic awareness — mirrors the training code exactly.
     */
    private getTrafficAwareness(pos: THREE.Vector3, obstacles: THREE.Mesh[]): {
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

            if (dz < 0 && Math.abs(dz) < scanRange) {
                if (Math.abs(dx) < 2.5) {
                    closestBehind = Math.min(closestBehind, Math.abs(dz));
                }
            }
        }

        // Restrict lane changes to right-side lanes only (same as training)
        if (currentLaneIdx <= 1) leftClear = 0.0;
        if (currentLaneIdx === 2) leftClear = 0.0;
        if (currentLaneIdx >= 3) rightClear = 0.0;

        return {
            aheadDist: 1.0 - Math.min(1.0, closestAhead / scanRange),
            leftClear,
            rightClear,
            rearDist: 1.0 - Math.min(1.0, closestBehind / scanRange)
        };
    }

    private detectLane(x: number): number {
        let minDist = Infinity;
        let bestIdx = 2;
        for (let i = 0; i < ALL_LANE_POSITIONS.length; i++) {
            const d = Math.abs(x - ALL_LANE_POSITIONS[i]);
            if (d < minDist) { minDist = d; bestIdx = i; }
        }
        return bestIdx;
    }

    /**
     * Download recorded data as JSON file.
     */
    downloadData(): void {
        if (this.samples.length === 0) {
            console.warn('[Recorder] No data to download');
            return;
        }

        const json = JSON.stringify({
            sampleCount: this.samples.length,
            networkShape: [13, 10, 6, 3],
            samples: this.samples
        }, null, 2);

        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `driving_data_${this.samples.length}samples.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        console.log(`[Recorder] Downloaded ${this.samples.length} samples`);
    }

    /**
     * Clear all recorded data.
     */
    clear(): void {
        this.samples = [];
        console.log('[Recorder] Data cleared');
    }

    /**
     * Get raw samples (for in-browser training).
     */
    getSamples(): RecordedSample[] {
        return this.samples;
    }

    /**
     * Load samples from a JSON file.
     */
    loadFromJSON(json: string): void {
        const data = JSON.parse(json);
        if (data.samples && Array.isArray(data.samples)) {
            this.samples = data.samples;
            console.log(`[Recorder] Loaded ${this.samples.length} samples`);
        }
    }
}
