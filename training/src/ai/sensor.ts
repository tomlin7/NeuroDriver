/**
 * Sensor system for AI cars.
 * 
 * Casts rays from the car in multiple directions to detect obstacles.
 * Returns normalized distances (0 = at collision, 1 = nothing within range).
 */
import * as THREE from 'three';

export interface SensorReading {
    distances: number[];   // Normalized 0..1 per ray (0=hit close, 1=clear)
    raySegments: { start: THREE.Vector3; end: THREE.Vector3; hit: boolean }[];
}

export class Sensor {
    rayCount: number;
    rayLength: number;
    raySpread: number;  // Total angle spread in radians

    constructor(rayCount: number = 7, rayLength: number = 40, raySpread: number = Math.PI * 0.6) {
        this.rayCount = rayCount;
        this.rayLength = rayLength;
        this.raySpread = raySpread;
    }

    /**
     * Cast rays from a position/direction and detect collisions with obstacle meshes.
     * Uses simple geometry-based raycasting (not physics raycaster) for speed.
     * 
     * @param position - World position of the car
     * @param heading  - Car's forward heading angle (radians, around Y axis)
     * @param obstacles - Array of meshes to test against (AI traffic boxes, road boundaries)
     * @param roadBounds - Lane boundaries { leftEdge, rightEdge } in X
     */
    cast(
        position: THREE.Vector3,
        heading: number,
        obstacles: THREE.Mesh[],
        roadBounds: { leftEdge: number; rightEdge: number }
    ): SensorReading {
        const distances: number[] = [];
        const raySegments: SensorReading['raySegments'] = [];
        const raycaster = new THREE.Raycaster();
        raycaster.far = this.rayLength;

        for (let i = 0; i < this.rayCount; i++) {
            // Spread rays from -raySpread/2 to +raySpread/2
            const rayAngle = heading +
                THREE.MathUtils.lerp(
                    this.raySpread / 2,
                    -this.raySpread / 2,
                    this.rayCount === 1 ? 0.5 : i / (this.rayCount - 1)
                );

            const direction = new THREE.Vector3(
                -Math.sin(rayAngle),
                0,
                -Math.cos(rayAngle)
            ).normalize();

            const origin = position.clone();
            origin.y = 0.5; // Cast from car center height

            raycaster.set(origin, direction);

            // Test against obstacle meshes
            let minDist = this.rayLength;
            let hitSomething = false;

            if (obstacles.length > 0) {
                const intersections = raycaster.intersectObjects(obstacles, false);
                if (intersections.length > 0) {
                    minDist = Math.min(minDist, intersections[0].distance);
                    hitSomething = true;
                }
            }

            // Test against road boundaries (virtual walls)
            // Left wall
            const leftWallDist = this.rayToLineDistance(origin, direction, roadBounds.leftEdge);
            if (leftWallDist !== null && leftWallDist < minDist) {
                minDist = leftWallDist;
                hitSomething = true;
            }

            // Right wall
            const rightWallDist = this.rayToLineDistance(origin, direction, roadBounds.rightEdge);
            if (rightWallDist !== null && rightWallDist < minDist) {
                minDist = rightWallDist;
                hitSomething = true;
            }

            const normalized = 1.0 - (minDist / this.rayLength);
            distances.push(normalized);

            const end = origin.clone().add(direction.clone().multiplyScalar(hitSomething ? minDist : this.rayLength));
            raySegments.push({ start: origin.clone(), end, hit: hitSomething });
        }

        return { distances, raySegments };
    }

    /**
     * Calculate distance from ray origin to a vertical line at x=lineX (infinite in Z).
     * Returns null if ray doesn't intersect.
     */
    private rayToLineDistance(origin: THREE.Vector3, direction: THREE.Vector3, lineX: number): number | null {
        if (Math.abs(direction.x) < 0.001) return null; // Ray parallel to line
        const t = (lineX - origin.x) / direction.x;
        if (t < 0 || t > this.rayLength) return null;
        return t;
    }
}
