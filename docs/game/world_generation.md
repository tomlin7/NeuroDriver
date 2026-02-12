# World Generation System

The simulation features an infinite, procedurally generated highway system constructed from discrete "chunks".

## World Management

The `WorldManager` class handles the lifecycle of world chunks.

### Chunk Spawning
- **Trigger**: New chunks are spawned based on the player's position (`car.position.z`).
- **Buffer**: The manager ensures there are always **10 chunks (1km)** ahead of the player and **2 chunks (200m)** behind.
- **Index-Based Tracking**: Chunks are stored in a `Map<number, WorldChunk>` where the key is the integer chunk index.

### Chunk Lifecycle
- **spawning**: `if (!this.chunks.has(i)) this.chunks.set(i, new WorldChunk(i, scene, physics));`
- **disposing**: Chunks further than 400m behind or 1.5km ahead are disposed of to save memory and physics calculation overhead.

## The `WorldChunk` Component

Each chunk is a 100m segment of road.

### Visual Components
- **Ground Plane**: A pure white plane used for the base environment.
- **Asphalt**: A dark grey plane (`0x1a1a1a`) representing the road surface.
- **Lane Markings**:
  - **Center Line**: White dashed marks.
  - **Lane Separators**: Grey dashed marks (`0x888888`) for lane boundaries.
  - **Shoulder Lines**: Solid white lines marking the road edge.

### Physics Components
- Each chunk creates a static physics box (`mass 0`) to provide a solid driving surface for the car.
- This box is registered with the Rapier engine: `physics.addMesh(physicsMesh, 0);`.

## Memory Management

When a chunk is disposed:
- All Three.js meshes are removed from the scene.
- Geometries and Materials are explicitly disposed of.
- The Rapier static physics body is removed from the physics world: `physics.world.removeRigidBody(this.physicsBody);`.
