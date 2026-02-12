# Controls & View Modes

The simulation provides an interactive experience with multiple driving perspectives and physics-based controls.

## Input Mapping

The following keys are bound to driving and system functions:

- **W / ArrowUp**: Accelerate (Apply engine force to all 4 wheels).
- **S / ArrowDown**: Brake / Reverse.
- **A / ArrowLeft**: Steer Left.
- **D / ArrowRight**: Steer Right.
- **Space**: E-Brake (Aggressive friction on all wheels).
- **R**: Reset car to the highway shoulder (parking sideway).
- **V**: Cycle View Mode (Third-person <-> First-person).

## View Perspectives

### Third-Person Follow (`viewMode: 'third'`)
- **Behavior**: Uses `OrbitControls` for free camera movement during inspection.
- **Driving**: Pinned follow logic keeps the camera at a constant relative offset from the car as it travels, ensuring stability at high speeds.
- **Initialization**: Automatically centers on the Ferrari with a 10m trailing distance.

### First-Person Cockpit (`viewMode: 'first'`)
- **Behavior**: Locks the camera inside the car at the driver's eye level.
- **Mouse Look**: Full 360-degree horizontal (Yaw) and 90-degree vertical (Pitch) look authority.
- **Cockpit Animation**: The steering wheel model is animated to match the actual steering input in real-time.
- **Interaction**: Uses `PointerLockAPI` to capture mouse movement for head rotation.

## Dynamic Visuals

### Dashboard Animation
The steering wheel is a separate component from the car body. It is parented to a pivot group that rotates based on the vehicle controller's steering state:

```typescript
if (steeringWheel) {
    const steering = vehicleController.wheelSteering(0) || 0;
    steeringWheel.rotation.y = -steering * 3; // Visual multiplier
}
```

### Motion Sync
The camera position is updated in every frame within the `animate` loop, ensuring zero lag between car movement and vantage point.
