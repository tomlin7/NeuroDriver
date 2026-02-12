# Traffic AI System

The Traffic AI system manages the behavior of non-player vehicles on the highway. It is designed to create a dynamic and reactive environment by enabling vehicles to sense their surroundings and make driving decisions autonomously.

## Core Component: `AIVehicle`

Each AI vehicle is an instance of the `AIVehicle` class. It manages its own state, mesh, and physics body.

### Properties
- `targetSpeed`: The desired cruising speed of the vehicle (randomly assigned).
- `laneIndex`: The current lane the vehicle is in (0 to 3).
- `directionZ`: The direction of travel (1 for oncoming, -1 for forward).
- `isChangingLane`: Boolean flag indicating if a lane change maneuver is in progress.
- `laneChangeCooldown`: Prevents rapid-fire lane changes.

## Sensing Logic

The AI performs a sensing pass in its `update` method:

1. **Current Lane Scanning**:
   - Iterates through all other vehicles (`allVehicles`) and the player.
   - Checks for vehicles in the same lane (`Math.abs(otherX - this.laneX) < 1.0`).
   - Determines if the obstacle is ahead (`isAhead`) and within range (`dist < 40m`).
   - If a slower vehicle is ahead, it sets `blocked = true` and matches the leader's speed.

2. **Blind Spot Detection**:
   - Before changing lanes, AI verifies if any vehicle is within 15m in the target lane.

3. **High-Speed Approach Check**:
   - Scans 50m behind in the target lane.
   - If a vehicle is approaching with a relative speed difference > 5m/s (AI) or 8m/s (Player), the lane change is aborted to avoid being rear-ended.

## Maneuver Execution

Lane switching is physics-based to ensure smooth transitions:

```typescript
// Calculate lateral steering speed
const dx = this.laneX - pos.x;
this.physicsBody.setLinvel({
    x: dx * 3.5, // Steering coefficient
    y: currentLinvel.y,
    z: targetVelZ
}, true);
```

The maneuver is considered complete once the vehicle is within 0.2m of the target lane's center.

## Adaptive Behavior

If an AI vehicle is blocked and cannot find a safe gap to change lanes, it will automatically reduce its speed to avoid a collision, maintaining a safe following distance until a lane becomes available.
