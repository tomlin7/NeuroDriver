# Simulation Architecture

The Tesla Simulation is built as a single-page application using **Three.js** for rendering and **Rapier** for physics simulation.

## System Overview

The application follows an asynchronous initialization pattern followed by a synchronous 60FPS animation loop.

### 1. Initialization (`init` and `initPhysics`)
- Setting up the Three.js `Scene`, `Camera`, and `WebGLRenderer`.
- Loading the Rapier WASM module and initializing the physics world.
- Loading the car model and initializing the `VehicleController`.
- Setting up event listeners for input (Keydown/Mousemove/Resize).

### 2. Main Animation Loop (`animate`)
The loop follows a strict update order to ensure visual stability and physical accuracy:

1. **Physics Step**: `physics.step()` advances the physics engine by 1/60s.
2. **Logic Updates**:
   - `worldManager.update()` spawns/culls road segments.
   - `trafficManager.update()` manages AI vehicle sensing and maneuvers.
3. **Control Updates**:
   - `updateCarControl()` applies driving inputs (acceleration, braking, steering) to the Rapier controller.
   - `vehicleController.updateVehicle()` calculates final vehicle state.
4. **Synchronization**:
   - Copies positions from Rapier rigid bodies (`proxyBox`) to Three.js groups (`car`).
   - Updates wheel positions and rotations.
   - Updates camera position based on current `viewMode`.
5. **Rendering**: `renderer.render(scene, camera)` draws the frame.

## Key Management Classes

### `WorldManager`
Manages the infinite road infrastructure. It uses a chunk-based approach to spawn road segments ahead of the player and destroy segments once they are far behind, maintaining a constant memory footprint.

### `TrafficManager`
Orchestrates the AI traffic simulation. It handles spawning AI vehicles in appropriate lanes and ensures they are updated every frame with access to the full simulation state (player position, other vehicles).

### `AIVehicle`
Encapsulates all logic for a single AI vehicle. This includes its own sensing logic (vision-like scanning of lanes) and its physics-based decision tree for overtaking and speed adjustment.

## State Management
Global simulation state (camera, scene, car, movement) is managed via top-level variables. This approach ensures maximum performance within the tight 16.6ms frame budget by avoiding complex dispatch systems.
