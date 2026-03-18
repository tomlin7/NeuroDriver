# Neuroevolution Training in NeuroDriver

## Overview

The **Training module** evolves a population of neural network-driven cars using **genetic algorithms** in a competitive, physics-based driving environment. Cars sense, think, and act autonomously; those achieving high fitness scores reproduce and mutate, creating successive generations. This unsupervised approach discovers novel driving strategies beyond any human training data but requires more computation time.

**Key Advantage**: Autonomous improvement; agents discover behaviors humans never demonstrated.  
**Key Disadvantage**: Slower convergence; requires careful fitness function tuning.

---

## Architecture

### System Overview

```
Initialize Population (50 agents)
        ↓
    Generation 1: Sense → Think → Act → Survive (30 seconds)
        ↓
    Fitness Evaluation (distance, speed, safety, style)
        ↓
    Selection (tournament + elite cloning)
        ↓
    Reproduction (crossover + mutation)
        ↓
    Generation 2: Spawn offspring from best parents
        ↓
    Repeat until convergence
```

### Environment

**Fixed Road Layout**:
- Length: 800 meters
- Width: 16 meters (4 lanes, 4m each)
- Lane division: 
  - Left lanes (indices 0–1): Oncoming traffic direction (−Z)
  - Right lanes (indices 2–3): Agent driving direction (−Z)
- Boundaries: Soft walls at x = ±8 (off-road kills agent)

**Traffic Scenario**:
- 4–8 autonomous traffic vehicles in left lanes
- Moving toward agents (+Z direction)
- Perform lane changes, collision avoidance
- Create challenging overtaking scenarios

**Physics**:
- Identical to imitation module: Rapier 3D rigid body + vehicle controller
- Car mass: 1500 kg
- Max engine force: 2000 N
- Wheel friction: 1000 N·s/m
- Suspension stiffness: 30 N/m (per wheel)
- Top speed: 70 m/s (natural limit from physics)

### Component Architecture

```
TrainingManager (main controller)
    ├── TrainingConfig (hyperparameters)
    ├── AgentCar[] (population of 50 agents)
    │   ├── brain: NeuralNetwork
    │   ├── sensor: Sensor
    │   ├── physicsBody: RigidBody (Rapier)
    │   ├── vehicleController: VehicleController
    │   └── fitness: number (accumulated score)
    └── Selection/Mutation operators (genetic algorithm)
        ├── Crossover() — inherit weights from parents
        ├── Mutate() — perturb weights randomly
        └── Tournament selection — pick strong parents
```

---

## Genetic Algorithm

### Population & Initialization

**Population Size**: 50 agents (configurable via `DEFAULT_CONFIG.populationSize`)

**Generation 1 Initialization**:
```
for i in 1..50:
    brain[i] = NeuralNetwork([13, 10, 6, 3])  // Random weights
    agent[i].brain = brain[i]
```

Random weights uniformly sampled:
$$
W_{ij} \sim \text{Uniform}(-1, 1)
$$
$$
b_j \sim \text{Uniform}(-1, 1)
$$

Subsequent generations from elite + mutated parents (see **Selection** below).

### Selection Operator: Tournament

**Step 1**: Rank all agents by fitness $F_i = f(\text{agent}_i)$ (descending).

**Step 2**: Identify elite: Top 5 agents (configurable; default `eliteCount=5`).

**Step 3**: Breeding pool:
```
Top 5 brains → topBrains[]

FOR i = 0 to populationSize-1:
    IF i < eliteCount:
        // Elite cloning: exact copy of best parent
        offspring[i] = clone(topBrains[i % 5])
    ELSE:
        // Non-elite: tournament selection + mutation
        parent = topBrains[random(0..4)]
        offspring[i] = clone(parent)
        mutate(offspring[i], mutationAmount=0.2)
```

**Mechanically**: Top 5 reproduce exactly (copy protection for high performers); others are mutated offspring of random elite members.

**Time complexity**: $O(P \log P)$ for sorting; $O(P \cdot L)$ for reproduction (P=population, L=network size).

### Mutation Operator

**Purpose**: Introduce variation and explore weight space.

**Implementation**: Interpolation-based mutation via `lerp()`.

For each weight $w$ in the network:
$$
w_{\text{new}} = \text{lerp}(w_{\text{old}}, r, m)
$$

where:
- $r \sim \text{Uniform}(-1, 1)$ — random target weight
- $m \in [0, 1]$ — mutation amount (intensity)
- $\text{lerp}(a, b, t) = a(1-t) + b \cdot t$ — linear interpolation

**Effect**:
- $m = 0$: No change (no mutation)
- $m = 0.2$: 20% of way toward random (small tweaks)
- $m = 0.5$: 50% toward random (significant perturbation)
- $m = 1.0$: Complete retraining; equivalent to random init

**Default mutation amount**: `mutationAmount = 0.2` (slightly biased toward parent behavior).

### Crossover Operator

**Purpose**: Blend genetic material from two parents.

**Implementation**: Uniform crossover at weight granularity.

For each weight $w_{ij}^{\text{child}}$:
$$
w_{ij}^{\text{child}} = \begin{cases}
w_{ij}^{\text{parent A}} & \text{if } \text{rand}() < 0.5 \\
w_{ij}^{\text{parent B}} & \text{otherwise}
\end{cases}
$$

**Process** (in current implementation via tournament selection):
1. Pick random parent A from top 5
2. Clone parent A (automatic crossover via inheritance)
3. Mutate offspring

Note: Pure crossover (two distinct parents) not explicitly used; mutation sampling implicitly mixes strategies.

---

## Fitness Function

### Design Philosophy

Fitness rewards **long-term forward progress** while penalizing unsafe or uncontrolled behaviors. It's a **multi-objective optimization** problem, with primary objective (distance) weighted heavily.

### Components

#### Primary Reward: Distance Traveled

$$
F_{\text{dist}} = d_{\text{forward}} \times 5.0
$$

where $d_{\text{forward}}$ = meters traveled in −Z direction (forward along road).

**Weight**: 5.0× (dominant term in total fitness).

**Rationale**: Agents that venture furthest explore road and find effective strategies.

**Range**: Typical [100, 500] points depending on generation (early: 50–100m; advanced: 200–400m).

#### Secondary Rewards

**Speed Bonus**: Reward maintaining decent forward velocity.
$$
F_{\text{speed}} = \begin{cases}
\bar{v} \times 2.0 & \text{if } \bar{v} > 5 \text{ m/s} \\
0 & \text{otherwise}
\end{cases}
$$

where $\bar{v}$ = average speed over generation. Encourages efficiency; slow slogging is less fit than fast cruising.

**Survival Bonus**: Mild reward for not crashing early.
$$
F_{\text{survive}} = t_{\text{alive}} \times 1.0
$$

where $t_{\text{alive}}$ = seconds survived (max ≈ 30 per generation).

**Overtaking Reward**: Rare, high-value behaviors.
$$
F_{\text{overtake}} = n_{\text{overtakes}} \times 30
$$

Detected when agent passes traffic vehicle while in valid right lane; incremental credit ($dt \times 0.1$ per frame).

#### Penalties

**Wrong Lane Time**: Penalize driving in oncoming left lanes.
$$
F_{\text{wrong\_lane}} = -t_{\text{oncoming}} \times 15
$$

Encourages staying in designated driving lanes (right: x > 0).

**Wrong Way Time**: Penalize moving against traffic (+Z direction in right lanes).
$$
F_{\text{wrong\_way}} = -t_{\text{against\_traffic}} \times 25
$$

Higher multiplier (25 vs. 15) because wrong-way driving is more dangerous than lane drift.

**Crash Penalty**: Penalize imminent collisions.
$$
F_{\text{crash}} = -n_{\text{crashes}} \times 10
$$

Counted once per collision event (transition into high front-sensor reading > 0.85), not per frame, to avoid double-penalizing stuck situations.

**Lane Deviation**: Penalize poor centering within lane.
$$
F_{\text{lane\_dev}} = -\int_0^{t} |x(t) - x_{\text{center}}(t)| \, dt \times 0.2
$$

Accumulated lateral distance from lane center. Mild weight (0.2) to encourage exploration without crushing aggressive lane changes.

**Steering Jerk**: Penalize jerky/unstable steering.
$$
F_{\text{jerk}} = -\frac{1}{N} \sum_{t} |\Delta \text{steering} (t)| \times 2
$$

$\Delta \text{steering}$ = change in steering from frame to frame. Encourages smooth, deliberate control.

### Total Fitness

$$
F_{\text{total}} = F_{\text{dist}} + F_{\text{speed}} + F_{\text{survive}} + F_{\text{overtake}} - F_{\text{wrong\_lane}} - F_{\text{wrong\_way}} - F_{\text{crash}} - F_{\text{lane\_dev}} - F_{\text{jerk}}
$$

Subject to:
$$
F_{\text{total}} = \max(0, F_{\text{total}})
$$

(Clamp to zero; agents that fail catastrophically still get 0 fitness, not negative.)

#### Sample Fitness Calculation

**Agent performance**:
- Distance: 250m → $250 \times 5 = 1250$
- Avg speed: 18 m/s → $18 \times 2 = 36$
- Survival: 28s → $28 \times 1 = 28$
- Overtakes: 2 → $2 \times 30 = 60$
- Wrong lane: 0s → $0 \times 15 = 0$
- Wrong way: 0s → $0 \times 25 = 0$
- Crashes: 1 → $1 \times 10 = -10$
- Lane dev: accumulated 15 → $15 \times 0.2 = -3$
- Jerk: avg 0.08/frame over 1680 frames → $−10$

$$
F = 1250 + 36 + 28 + 60 + 0 + 0 - 10 - 3 - 10 = \boxed{1351}
$$

### Tuning Guidelines

| Issue | Symptom | Adjustment |
|-------|---------|-------------|
| Population stuck at low fitness | All agents crash early or go backward | Reduce penalty weights (e.g., crash penalty → 5); reward survival more |
| Agents exceed road bounds | Drive off-road or into oncoming lanes | Increase lane/wrong-way penalties; tighten road boundary thresholds |
| Convergence plateau early | Fitness peaks at generation 5–10, stalls | Increase mutation rate; decrease elite bias (copy fewer elites exactly) |
| Jerk penalty too high | Agents drive stiffly, crash on curves | Reduce jerk weight (2.0 → 0.5) or sample steering less frequently |
| Distance varies wildly | Fitness inconsistent across identically seeded runs | Increase determinism (fewer randomized traffic spawns); check seed |

---

## Kill Conditions

An agent dies (removed from simulation) if any condition triggers:

| Condition | Threshold | Rationale |
|-----------|-----------|-----------|
| **Off-road** | $x < -10$ or $x > 10$ (±2m margin) | Collided with boundary; cannot recover |
| **Flipped** | $y < -1$ or $y > 4$ | Vehicle upside-down or launched; unrecoverable |
| **Stuck** | Speed $< 0.5$ m/s for $> 4$ seconds | Engine failure or infinite loop; remove to free compute |
| **Wrong way** | Velocity $+Z > 3$ m/s for $> 2$ seconds | Driving backward into oncoming; dangerous and unsalvageable |
| **Timed out** | Generation elapsed $> 30$ seconds | Hard limit; all agents killed to start next generation |
| **Wrong lane too long** | In left lanes for $> 4$ seconds | Persistent navigation failure; encourage lane discipline |

**Alive count** displayed as progress indicator. When all agents dead or timer expires: **End Generation** → fitness sorting → reproduction → spawn generation 2.

---

## Sensor System (Shared with Imitation Module)

### Architecture

Identical to imitation learning module [see IMITATION.md for details]. Key parameters:

- **7 rays** in 108° fan, 40m range
- **13 inputs** total: [7 ray distances, speed, lane position, traffic awareness]
- **3 outputs**: [steering, accel/brake, lane change intent]

### Traffic Awareness Computation

Beyond raw rays, agents compute high-level scene understanding:

**Ahead distance**: Normalized Z-distance to closest vehicle in front
$$
d_{\text{ahead}} = 1.0 - \min(1.0, z_{\min} / 50)
$$

where $z_{\min}$ = closest traffic Z-distance in −Z direction (forward).

**Lane clear flags**:
- `leftClear`: 1 if no traffic within 30m in adjacent left lane; else 0
- `rightClear`: 1 if no traffic within 30m in adjacent right lane; else 0

(Prevents illegal left turns into oncoming lanes.)

**Behind distance**: Normalized Z-distance to closest vehicle behind
$$
d_{\text{behind}} = 1.0 - \min(1.0, z_{\text{rear}} / 50)
$$

Enables defensive awareness; agents can learn to avoid overly aggressive traffic.

---

## Neural Network & Control

### Network Architecture

Same as imitation module: [13 → 10 → 6 → 3] with tanh activations.

**Forward pass** (inference):
$$
h_1 = \tanh(W_1 x + b_1)
$$
$$
h_2 = \tanh(W_2 h_1 + b_2)
$$
$$
y = \tanh(W_3 h_2 + b_3)
$$

**No backpropagation** during evolution; weights updated only via mutation/crossover.

### Output Interpretation

**Output[0] — Steering**: Range [−1, 1]
- Applied to vehicle controller wheel angles
- Dynamic angle limits at high speed (safety)

**Output[1] — Accel/Brake**: Range [−1, 1]
- Positive: Accelerate (up to 2000 N engine force)
- Negative: Brake (proportional braking torque)
- ~0: Coast with engine braking

**Output[2] — Lane Change Intent**: Range [−1, 1]
- $< −0.3$: Steer left for lane change
- $> 0.3$: Steer right for lane change
- Else: Maintain current lane

Network learns to interpret all three outputs simultaneously; no explicit action selection.

---

## Generation Lifecycle

### Phase 1: Initialization (Generation 1)

```
for i = 0 to populationSize-1:
    brain[i] = randomNetwork()
    agent[i] = createCar(brain[i], spawnLane = i % 2)
    agent[i].fitness = 0
```

All agents spawned at rear of road (z ≈ −30m), staggered across right lanes.

### Phase 2: Simulation (30 seconds per generation)

Each frame (60 FPS):

```
for each alive agent:
    sense()               // Read sensors + traffic awareness
    think()              //  NN inference
    act()                 // Apply controls to physics
    evaluate()           // Update fitness metrics
    checkKillConditions()
```

**Sensor reading** → **NN feedforward** → **Control application** → **Physics step** → **Fitness accum**.

Frame detailed in updateAgent() [see code section].

### Phase 3: Selection & Reproduction

```
sort(agents, by.fitness, descending)

topBrains = agents[0..4].brain  // Elite (5)

for i := 0 to populationSize-1:
    if i < eliteCount:
        newBrain[i] = clone(topBrains[i])
    else:
        parent = topBrains[random(0..4)]
        newBrain[i] = mutatate(clone(parent), amount=0.2)
```

### Phase 4: New Generation Spawn

```
despawnAll(agents)  // Clean up physics bodies, meshes

agents = []
for i := 0 to populationSize-1:
    agent[i] = createCar(newBrain[i], ...)
    agents.push(agent[i])

generation++
generationTimer = 0
```

**Total cycle time**: ~30s simulation + 2-3s selection/spawn = 33–35s per generation.

---

## Configuration & Hyperparameters

```typescript
export const DEFAULT_CONFIG: TrainingConfig = {
    populationSize: 50,        // Number of agents per generation
    mutationRate: 0.4,         // Fraction of population to mutate (deprecated)
    mutationAmount: 0.2,       // Intensity of mutation (0..1)
    eliteCount: 5,             // Top agents to keep exactly
    generationTimeLimit: 30,   // Seconds per generation
    networkShape: [13, 10, 6, 3]
};
```

### Tuning Guide

| Parameter | Range | Default | Notes |
|-----------|-------|---------|-------|
| **populationSize** | 20–100 | 50 | Larger = more exploration, slower iterations; smaller = faster but less diversity |
| **mutationAmount** | 0.05–0.5 | 0.2 | Higher = more exploratory mutation; lower = refine elite; too high risks throwing away good solutions |
| **eliteCount** | 1–10 | 5 | Higher preserves winners; lower encourages diversity. Rule of thumb: 10% of population |
| **generationTimeLimit** | 10–60s | 30s | Longer = more complex behaviors can develop; shorter = faster iterations (good for research) |

### Recommended Configurations

**Fast convergence** (research):
```
populationSize: 30
mutationAmount: 0.3
eliteCount: 3
generationTimeLimit: 15s
// 100 generations in ~30 minutes
```

**High-quality evolution** (publication-grade):
```
populationSize: 100
mutationAmount: 0.15
eliteCount: 10
generationTimeLimit: 45s
// 50 generations in ~50 minutes; excellent diversity
```

---

## Vehicle Control System

### Sensor-to-Control Mapping

The vehicle controller integrates NN outputs with physics constraints:

**Steering**:
1. Raw output: steering $\in [-1, 1]$
2. Dynamic angle: $\theta_{\max}(v) = 45° \times \max(0.15, 1 - v/60)$
3. Applied steering: $\theta = \theta_{\max} \times \text{steering}$

High-speed steering limited to prevent skids and loss of control.

**Acceleration/Braking**:
1. Obstacle-aware: If front sensor $> 0.6$, override to brake (safety)
2. Smooth ramping: Acceleration force stepped by accelStep = 40 N/frame
3. Max force: 2000 N (same as player car)
4. Limiting: If speed $> 70$ m/s, apply gentle braking

**Lane Change**:
1. Intent: If output[2] $\in [-1, -0.3]$ or $(0.3, 1]$, attempt lane change
2. Speed check: Lane changes slower at high speed (speedFactor)
3. Braking assist: If obstacle ahead AND lane changing, apply extra brake to slow down first

### Pseudo-code: applyControls()

```
function applyControls(agent, steerOutput, accelOutput, laneChangeOutput, dt):
    
    // Read front sensor danger level
    frontProximity = average(sensorReading.distances[2:5])
    
    // ENGINE FORCE
    if frontProximity > 0.6:
        // Obstacle ahead: brake hard
        accelerateForce += accelStep * (frontProximity - 0.6) / 0.4 * 2
    else if accelOutput > 0.1:
        accelerateForce -= accelStep * accelOutput  // Accelerate
    else if accelOutput < -0.3:
        accelerateForce += accelStep * |accelOutput|  // Brake via engine
    // else: coast
    
    applyEngineForce(agent, accelerateForce)
    
    // STEERING
    effectiveSteering = steerOutput
    if |laneChangeOutput| > 0.3:
        speedFactor = max(0.2, 1.0 - speed / 40)
        laneChangeBias = laneChangeOutput * 0.4 * speedFactor
        effectiveSteering = steerOutput * 0.5 + laneChangeBias * 0.5
    
    // Smooth steering dynamics
    if |effectiveSteering| > 0.05:
        steeringValue += effectiveSteering * steerRate * dt
    else:
        steeringValue → 0 (asymptotically decay)
    
    angle_max = 45° * max(0.15, 1 - speed / 60)
    finalAngle = angle_max * steeringValue
    applyWheelSteering(agent, 0, finalAngle)  // Front-left wheel
    applyWheelSteering(agent, 1, finalAngle)  // Front-right wheel
    
    // SPEED LIMITING
    baseMaxSpeed = 70
    steerIntensity = |finalAngle| / angle_max
    maxSpeed = baseMaxSpeed * (1 - steerIntensity * 0.4)
    if speed > maxSpeed:
        scale velocity to maxSpeed
    
    // BRAKING
    brakePower = 0
    if coast: brakePower = 5  // Engine braking
    if accelOutput < -0.3: brakePower = 50 * |accelOutput|  // NN brake
    if frontProximity > 0.5: brakePower = max(brakePower, (frontProximity - 0.5) * 120)
    
    applyBrakes(agent, brakePower)
    vehicleController.updateVehicle(dt)
```

---

## Convergence & Learning Curves

### Typical Evolution

**Generation 1–5**: Ground truth establishing
- Distance: 20–80m (random exploration)
- Fitness: 50–300 (high variance)
- Crashes: 80–100% of population

**Generation 6–20**: Smart strategies emerging
- Distance: 150–250m (better steering control)
- Fitness: 500–1200
- Accidents: 40–60% of population

**Generation 21–50**: Convergence
- Distance: 300–450m (efficient overtaking)
- Fitness: 1500–2500
- Accidents: 10–30% of population
- Best agent often completes 800m without crash

### Fitness Plateau

After ~30–50 generations, best-of-generation fitness plateaus (law of diminishing returns).

**Biological analogy**: Evolution finds local optima; further improvement requires novel mutations (rare) or fitness function redesign.

**Mitigation**:
- **Increase mutation amount** slightly (0.2 → 0.25) to escape local optima
- **Reintroduce randomness**: Spawn some agents with random brains each generation (5–10%)
- **Multi-objective fitness**: Add new reward(s) (fuel efficiency, passenger comfort) to discover different strategies

---

## Visualization & Monitoring

### Real-time HUD

During simulation, on-screen display updates every frame:

```
Generation: 42 | Alive: 38/50
Best Fitness: 2345.6 | Avg Fitness: 1204.3
Leader Distance: 375m | Avg Speed: 22.5 m/s
```

### Generation Summary (console log)

After generation ends:
```
Gen 42 | Best: 2345.6 | All-Time: 2891.2 | Dist: 375m | AvgSpd: 22.5 | LaneDev: 8.3 | Overtakes: 3.2
```

Tracks fitness, distance, speed, lane adherence, and overtaking success.

### Learning Curve

Fitness per generation plotted in interactive graph:
- X-axis: Generation number
- Y-axis: Best fitness (line), average fitness (shaded area)
- Trend: Should increase monotonically, level off around generation 30–50

---

## Implementation Details

### Code Organization

```
training/
├── src/
│   ├── main.ts              # Entry point; manages TrainingManager
│   ├── hud.ts               # Displays generation stats, fitness graph
│   ├── physics.ts           # Rapier wrapper (shared with imitation/)
│   └── ai/
│       ├── training.ts      # TrainingManager class
│       ├── network.ts       # NeuralNetwork (genetic operators)
│       └── sensor.ts        # Sensor system
├── index.html
├── main.css
├── package.json
├── tsconfig.json
├── vite.config.js           # Build config
└── public/
    └── models/ferrari/      # Car meshes
```

### Key Classes

**TrainingManager**
```typescript
class TrainingManager {
    config: TrainingConfig;
    agents: AgentCar[];
    generation: number;
    generationTimer: number;
    bestFitness: number;
    bestFitnessAllTime: number;
    bestBrain: NeuralNetwork | null;
    
    initialize(scene, physics): void
    update(dt): void
    spawnGeneration(): void
    updateAgent(agent, dt, obstacles): void
    endGeneration(): void
    calculateFitness(agent): number
}
```

**AgentCar**
```typescript
interface AgentCar {
    id: number;
    brain: NeuralNetwork;
    sensor: Sensor;
    physicsBody: RigidBody;
    vehicleController: VehicleController;
    
    fitness: number;
    alive: boolean;
    distanceTraveled: number;
    avgSpeed: number;
    wrongWayTime: number;
    wrongLaneTime: number;
    stuckTime: number;
    crashCount: number;
    overtakeCount: number;
    ...
}
```

### State Machine

```
Agent Lifecycle:
    Spawn → Alive=true
       ↓
    Update (every frame while alive)
       ↓
    KillCondition triggered?
       └─ Yes → Alive=false, removed from sim
       └─ No  → Fitness accumulated, continue
       ↓
    Generation timer expires?
       └─ Yes → End generation, breed new population
       └─ No  → Continue simulation
```

---

## Comparison with Imitation Learning

| Aspect | Neuroevolution | Imitation Learning |
|--------|---------------|--------------------|
| **Learning paradigm** | Unsupervised (self-discovery) | Supervised (labeled data) |
| **Algorithm** | Genetic algorithm | Backpropagation |
| **Data source** | Simulation fitness signal | Human driving examples |
| **Optimization method** | Mutation + tournament selection | Gradient descent |
| **Training time** | Hours (50 generations) | Minutes (200 epochs) |
| **Data requirement** | None (autonomous) | 10k–50k samples |
| **Convergence** | Oscillating; can exceed human | Monotonic; bounded by human |
| **Final performance** | Potentially superhuman | Limited to expert quality |
| **Interpretability** | Black-box (emergent behaviors) | White-box (weight visualization) |
| **Stability** | High variance between runs | Deterministic, low variance |
| **Generalization** | Depends on fitness reward coverage | Limited to training distribution |

### Hybrid Workflow

**Bootstrapping evolution with imitation**:

1. Record 30 minutes of human driving → 30k samples
2. Train imitation network to MSE loss ≈ 0.08
3. Export trained brain
4. Initialize neuroevolution with: elite 5 copies of imitation brain + 45 mutant offspring
5. Evolve: usually 50% fewer generations to reach plateau (25 vs. 50 gens)

**Justification**: Imitation provides "warm start"—agents know basic strategies (lane centering, obstacle avoidance) and refine via evolution, rather than learning from random noise.

---

## Research Extensions

### Multi-objective Optimization

Extend fitness to balance multiple objectives:
$$
F = w_1 \cdot F_{\text{distance}} + w_2 \cdot F_{\text{efficiency}} + w_3 \cdot F_{\text{comfort}} + \ldots
$$

where $w_i$ are weights. Enables Pareto frontier of solutions (fast-but-jerky vs. smooth-but-slow).

**Tool**: NSGA-II (Non-dominated Sorting GA II) for multi-objective evolution.

### Novelty Search

Instead of fitness, reward **behavioral novelty**:
$$
\text{Novelty}(\text{behavior}_i) = \text{distance to } k\text{-NN neighbors in behavior space}
$$

Encourages discovery of diverse strategies, even if individually low-fitness. Often escapes local optima.

**Reference**: Lehman & Stanley (2011), "Abandoning Objectives"

### Transfer Learning

Train on simple 300m road; transfer best brains to:
- Longer roads (800m)
- Weather conditions (fog, rain affecting sensors)
- Different traffic densities
- New vehicle physics (heavier cars, less grip)

Evolved brains often generalize partially; fine-tune via 5–10 additional generations.

### Coevolution

Simultaneously evolve agents AND traffic AI. Traffic evolves to be challenging; agents adapt to harder opponents. Creates Arms-race dynamic; agents often discover novel strategies.

---

## Troubleshooting

### Issue: Population crashes within first 5 seconds

**Causes**:
- Road boundary thresholds too tight
- Spawn positions in obstacles
- Traffic spawning at agent positions

**Fix**:
```typescript
// Increase margin to off-road threshold
const offRoad = pos.x < ROAD_LEFT_EDGE - 5;  // was -2

// Stagger spawn positions further
const zOffset = -(50 + row * 15);  // was -(30 + row * 12)
```

### Issue: Fitness plateaus at generation 10

**Causes**:
- Mutation amount too low; not enough variation
- Elite count too high; insufficient diversity pressure
- Fitness function rewards achieved early (e.g., just staying on road)

**Fix**:
```typescript
mutationAmount: 0.3,    // was 0.2
eliteCount: 3,          // was 5
// Add novelty bonus to distance (reward NEW paths)
fitness += Math.random() * 50;  // Small stochastic bonus
```

### Issue: Agents never learn to overtake

**Causes**:
- Overtake reward too low compared to distance reward
- Traffic always in agent lanes (no passing lanes)
- Lane change penalty > overtake reward

**Fix**:
```typescript
fitness += agent.overtakeCount * 50;  // was 30
fitness -= agent.wrongLaneTime * 5;   // was 15 (reduce penalty)
```

---

## References

- **Genetic Algorithms**: Holland (1992), "Adaptation in Natural and Artificial Systems"
- **Neuroevolution**: Stanley & Miikkulainen (2002), "Evolving Neural Networks Through Augmenting Topologies"
- **NEAT**: Stanley (2004), "Competitive Coevolution Through Evolutionary Complexification"
- **Multi-objective GA**: Deb et al. (2002), "A Fast and Elitist Multiobjective Genetic Algorithm: NSGA-II"
- **Novelty Search**: Lehman & Stanley (2011), "Abandoning Objectives: Evolution through the Search for Novelty Alone"
- **Practical Deep Learning**: Goodfellow et al. (2016), "Deep Learning" (MIT Press), Ch. 14–16

---

## See Also

- [IMITATION.md](IMITATION.md) — Supervised learning via backpropagation
- [docs/game/physics.md](../game/physics.md) — Vehicle physics implementation
- [docs/TRAFFIC_CONCEPTS.md](TRAFFIC_CONCEPTS.md) — Traffic AI behavior
