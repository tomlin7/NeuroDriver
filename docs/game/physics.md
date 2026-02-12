# Physics Integration Guide

The simulation uses **Rapier**, a high-performance 2D and 3D physics engine written in Rust, compiled to WebAssembly (WASM).

## Engine Setup

The physics world is initialized in `physics.ts` and used via `RapierPhysics()` in `main.ts`.

### World Properties
- **Gravity**: Set to `{ x: 0, y: -9.81, z: 0 }`.
- **Step Frequency**: Synchronized with the animation loop at 60Hz.

## Vehicle Physics

The player car uses a dedicated `VehicleController` provided by Rapier, which simulates complex vehicle dynamics.

### Chassis
- Represented by a `RigidBody` with a proxy box shape.
- Mass is set to 1500kg for realistic momentum.

### Wheels
- Four wheels are added to the controller with specific suspension settings:
  - **Suspension Stiffness**: 30.0 for a sporty, firm feel.
  - **Friction Slip**: 1000.0 for high grip.
  - **Suspension Rest Length**: 0.3m (lowered stance).

## Control Logic

### Progressive Steering
Steering is not instantaneous. We implement a "steering rack" that moves toward the input target at a fixed rate, providing a more weighted, physical feel.

```typescript
if (steerTarget !== 0) movement.steeringValue += steerTarget * steerRate * dt;
else movement.steeringValue = returnToCenter(movement.steeringValue);
```

### Speed-Aware Authority
To prevent flipping at high speeds, steering authority is dynamically reduced as the car goes faster.

```typescript
const speedFactor = Math.max(0.15, 1.0 - (speed / 60)); // Taper down at high speed
const dynamicSteerAngle = baseSteerAngle * speedFactor;
```

## Physics-Visual Synchronization

The visual mesh (Ferrari model) is a child of a `THREE.Group`. In every frame, we copy the translation and rotation of the physics `proxyBox` to this group:

```typescript
if (chassis && car && proxyBox) {
    car.position.copy(proxyBox.position);
    car.quaternion.copy(proxyBox.quaternion);
}
```
