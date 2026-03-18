# Imitation Learning in NeuroDriver

## Overview

The **Imitation Learning module** trains neural networks to replicate expert human driving behavior via supervised learning. A player drives freely while a recorder captures sensor readings and control outputs; this dataset trains a network using backpropagation to minimize prediction error. This approach is fast and stable but limited by data quality—networks cannot exceed the human expert's performance.

**Key Advantage**: Rapid convergence when high-quality human data is available.  
**Key Limitation**: Cannot discover behaviors absent from training data; no autonomous improvement.

---

## Architecture

### System Components

The imitation learning pipeline consists of three main components:

```
        Player (Human)
             ↓ [drives the car]
        Sensor System
             ↓ [reads obstacles & environment]
        DataRecorder
             ↓ [captures (input, output) pairs]
        Training Dataset
             ↓ [shuffled, batched]
        ImitationTrainer
             ↓ [backpropagation]
        Neural Network Brain
             ↓ [trained weights]
        JSON Export
             ↓ [deployment or testing]
```

### Component Details

#### DataRecorder

**Purpose**: Capture human driving data during gameplay.

**Data Structure**:
```typescript
interface RecordedSample {
    inputs:  number[];   // 13 sensor readings
    targets: number[];   // 3 control outputs
}
```

**Sampling Strategy**:
- **Frame skipping**: Records every 3rd frame (60 fps → 20 samples/sec)
  - Reduces redundancy and dataset size
  - Captures temporal diversity without over-sampling similar states
- **Speed filtering**: Skips frames where car speed < 0.5 m/s
  - Avoids idle states that don't represent meaningful driving
  - Ensures dataset contains only behaviorally rich moments

**Input Vector (13 dimensions)**:

| Index | Source | Range | Meaning |
|-------|--------|-------|---------|
| [0–6] | Raycast sensor | [0, 1] | Normalized obstacle distances (7 rays) |
| [7] | Speedometer | [0, 1] | Normalized forward speed (max 30 m/s) |
| [8] | Position | [-1, 1] | Lateral position on road (center = 0) |
| [9] | Traffic scan | [0, 1] | Closest vehicle ahead distance |
| [10] | Lane logic | {0, 1} | Left lane clear for passing? |
| [11] | Lane logic | {0, 1} | Right lane clear for passing? |
| [12] | Traffic scan | [0, 1] | Closest vehicle behind distance |

**Output Vector (3 dimensions)**:

| Index | Source | Range | Meaning |
|-------|--------|-------|---------|
| [0] | Steering wheel | [-1, 1] | -1 = full left, +1 = full right |
| [1] | Accelerator/Brake | [-1, 1] | -1 = full brake, +1 = full accel |
| [2] | Lane change | [0, 0] | Always 0 (humans don't signal intent) |

#### ImitationTrainer

**Purpose**: Train a neural network to map inputs → outputs using gradient descent.

**Network Architecture**:
```
Input Layer:  13 neurons (sensor readings)
             ↓
Hidden Layer 1: 10 neurons (ReLU equivalent via tanh)
             ↓
Hidden Layer 2: 6 neurons (ReLU equivalent via tanh)
             ↓
Output Layer: 3 neurons (control outputs)
```

**Activation Function**: Hyperbolic Tangent (tanh)
$$
\text{tanh}(x) = \frac{e^x - e^{-x}}{e^x + e^{-x}}
$$

Maps input to range $[-1, 1]$, providing saturation bounds.

**Loss Function**: Mean Squared Error (MSE)
$$
L = \frac{1}{m} \sum_{i=1}^{m} (y_i - \hat{y}_i)^2
$$

where $m = 3$ (number of outputs), $y_i$ is the target (human output), and $\hat{y}_i$ is the network prediction.

### Training Algorithm: Backpropagation

#### Forward Pass
Input propagates through layers, storing activations at each level:
$$
a^{(l)} = \text{tanh}(z^{(l)})
$$
$$
z^{(l)} = W^{(l)} a^{(l-1)} + b^{(l)}
$$

where $W^{(l)}$ and $b^{(l)}$ are weights and biases of layer $l$.

#### Backward Pass
Compute gradients via chain rule. Output layer deltas:
$$
\delta^{(L)} = (a^{(L)} - y) \odot \text{tanh}'(z^{(L)})
$$

where $\odot$ is element-wise multiplication and:
$$
\text{tanh}'(x) = 1 - \tanh^2(x)
$$

Propagate backward through layers:
$$
\delta^{(l)} = (W^{(l+1)^T} \delta^{(l+1)}) \odot \text{tanh}'(z^{(l)})
$$

#### Weight Update
Gradient descent with learning rate $\eta$:
$$
W^{(l)} \leftarrow W^{(l)} - \eta \frac{\partial L}{\partial W^{(l)}}
$$
$$
b^{(l)} \leftarrow b^{(l)} - \eta \frac{\partial L}{\partial b^{(l)}}
$$

where:
$$
\frac{\partial L}{\partial W^{(l)}} = \delta^{(l)} (a^{(l-1)})^T
$$

### Hyperparameters

| Parameter | Default | Notes |
|-----------|---------|-------|
| **Epochs** | 200 | Full passes over dataset; typical range [100, 500] |
| **Learning Rate (η)** | 0.005 | Controls gradient step magnitude; higher = faster but unstable; typical [0.001, 0.01] |
| **Batch Size** | 10 epochs | Training chunked in 10-epoch blocks to keep UI responsive |
| **Network Shape** | [13, 10, 6, 3] | Fixed architecture; can be experimented with [13, 16, 8, 3] for larger models |

**Tuning Guidelines**:
- **High loss plateau**: Increase learning rate (η) or add hidden neurons
- **Loss oscillating**: Decrease learning rate or regularize weights
- **Convergence slow**: Collect more diverse human data (different roads, weather, traffic patterns)
- **Overfitting**: Add noise to training data or reduce hidden layer size

---

## Workflow & Usage

### Step 1: Record Driving Data

Player controls car with keyboard/mouse while recorder captures frames:
```
Duration: 10–20 minutes of continuous driving
Target: 10,000–50,000 samples per dataset
Environment: Varied road conditions, traffic densities, lane scenarios
```

**Quality factors**:
- **Smoothness**: Avoid jerky steering/acceleration; recorder smoothness often correlates with training loss
- **Coverage**: Drive in all lanes, at various speeds, handle traffic encounters
- **Consistency**: Use consistent control style (ramming vs. defensive driving biases network)

### Step 2: Export Dataset

Downloaded JSON contains array of recorded samples:
```json
{
  "samples": [
    {"inputs": [0.5, 0.3, ..., 0.8], "targets": [0.1, 0.2, 0]},
    {"inputs": [0.5, 0.4, ..., 0.7], "targets": [0.15, 0.1, 0]},
    ...
  ]
}
```

### Step 3: Load Dataset into Trainer

```
Upload JSON file → UI parses samples → Trainer.loadFromFile()
```

### Step 4: Train Network

```
Configuration: epochs=200, η=0.005
Process: Loop over dataset 200 times, shuffle each epoch
Batching: Train 10 epochs at a time (yields to UI)
Duration: ~5–30 seconds depending on dataset size
Output: Real-time loss graph; should decrease monotonically
```

**Expected convergence**:
- **Iteration 1**: Loss ~0.3–0.5 (network guesses randomly)
- **Iteration 50**: Loss ~0.1–0.2 (basic features learned)
- **Iteration 200**: Loss ~0.05–0.15 (plateaus; further training yields diminishing returns)

### Step 5: Export Trained Brain

Trained brain serialized as JSON:
```json
{
  "levels": [
    {
      "inputCount": 13,
      "outputCount": 10,
      "weights": [[w00, w01, ...], ...],
      "biases": [b0, b1, ...]
    },
    ...
  ]
}
```

**Uses**:
- Deploy to gameplay (imitation agent drives)
- Seed population in neuroevolution training (faster convergence)
- Transfer learn onto new road layouts

---

## Sensor System (Shared with Training Module)

### Raycast Configuration

**Overview**: 7 closely-spaced ray sensors in a 108° fan pattern, 40m range.

```
        Front
          |
       /  |  \
      /   |   \
   -54°   0°  +54°    (spread over 7 rays)
    |           |
    |     Car   |
    \_________/
```

**Sensor Parameters**:
- **Ray count**: 7
- **Ray spacing**: Uniform; $\theta_i = \text{heading} + \text{lerp}(54°, -54°, i / 6)$
- **Max range**: 40 meters
- **Cast height**: 0.5m (car center)
- **Update frequency**: Every frame + every 3rd frame for recording

### Obstacle Detection

Rays intersect against:
1. **Traffic vehicle meshes** (other cars on road)
2. **Road boundaries** (virtual walls at edges)
   - Left edge: x = -8
   - Right edge: x = +8

### Output Normalization

Raw distance → normalized output:
$$
d_{\text{normalized}} = 1.0 - \frac{d_{\text{hit}} \text{ or } d_{\text{max}}}{d_{\text{max}}}
$$

**Range**: [0, 1]
- **0**: Collision imminent (obstacle at car or beyond 40m)
- **0.5**: Obstacle 20m away
- **1**: Clear ahead, no obstacles within 40m

### Traffic Awareness (Advanced)

Beyond raw rays, recorder also computes:

**Vehicle Scan (50m radius)**:
- **Ahead distance**: Horizontal distance to closest traffic vehicle in front
- **Behind distance**: Horizontal distance to closest traffic vehicle behind
- **Lane clear (left/right)**: Boolean flags; true if adjacent lanes clear within 30m

This structure allows network to reason about overtaking windows and defensive driving.

---

## Mathematical Analysis

### Dataset Characteristics

Given human driving dataset $D = \{(x_i, y_i)\}_{i=1}^N$:

**Input distribution**: Bimodal across $\mathbb{R}^{13}$
- Dominant mode: Center lane driving (low steering, normalized speed ~0.5)
- Secondary mode: Reactive behaviors (high steering, variable accel)

**Output distribution**: Non-Gaussian
- Steering: Often unimodal (center-seeking, curves minor)
- Accel/brake: Bimodal (accelerate vs. brake vs. coast)
- Lane change: Sparse (humans rarely signal explicitly)

### Approximation Power

A network $[13, 10, 6, 3]$ with tanh activations is a **universal function approximator** in the limit of sufficient data and training—it can fit arbitrary smooth mappings $\mathbb{R}^{13} \to \mathbb{R}^3$ to arbitrary precision (Cybenko, 1989).

**Practical implications**:
- Network capacity is sufficient for driving (well-understood as continuous control)
- Bottleneck is data quality & quantity, not model size
- Expanding to $[13, 16, 8, 3]$ offers marginal gains on small datasets

### Generalization & Overfitting

**Training loss** (MSE on observed data) often reaches:
$$
L_{\text{train}} \approx 0.03 - 0.08
$$

**Validation loss** (unseen data during training):
- If $L_{\text{val}} \approx L_{\text{train}}$: Network generalizes well
- If $L_{\text{val}} \gg L_{\text{train}}$: Overfitting; human data was too specialized or biased

**Mitigation**:
- Collect diverse data across multiple human drivers
- Add L2 regularization: $L_{\text{regularized}} = L + \lambda \|W\|^2$
- Early stopping: Monitor validation loss, stop if it increases for N epochs

---

## Advantages & Limitations

### Advantages

| Aspect | Benefit |
|--------|---------|
| **Training speed** | 5–30 seconds; no simulation overhead |
| **Stability** | Supervised learning is well-understood; convergence guaranteed (convex for linear models) |
| **Data transparency** | Can inspect failed predictions; identify problematic scenarios |
| **Simplicity** | No hyperparameter tuning of fitness functions or mutation rates |
| **Deployment** | Trained brain immediately functional; no domain knowledge required |
| **Reasoning** | Can debug which inputs drove each decision; weights are interpretable |

### Limitations

| Aspect | Constraint |
|--------|-----------|
| **Ceiling performance** | Cannot exceed human expert; bound by training data quality |
| **Expert-dependent** | Biases and errors from human driver propagate to network |
| **Narrow domain** | Poor generalization to unseen road types or traffic patterns |
| **No autonomous improvement** | Network never discovers novel strategies; static after training |
| **Sample efficiency** | Requires thousands of labeled examples (vs. RL which learns from sparse rewards) |
| **Imbalanced data** | Rare events (crashes, near-misses) underrepresented; network becomes risk-averse |

---

## Comparison with Neuroevolution (Training Module)

| Dimension | Imitation Learning | Neuroevolution |
|-----------|-------------------|-----------------|
| **Learning paradigm** | Supervised (labeled data) | Unsupervised (self-discovery) |
| **Optimization method** | Backpropagation (gradient descent) | Genetic algorithm (mutation + selection) |
| **Data requirement** | 10k–50k human samples | 0 (generates own fitness signal) |
| **Training time** | Seconds | Hours (many generations) |
| **Convergence** | Monotonic; plateaus at human level | Oscillating; can exceed human level |
| **Variance** | Low (deterministic backprob) | High (stochastic mutation) |
| **Final behavior** | Predictable (replicates human) | Emergent (novel strategies possible) |
| **Interpretability** | High (weights + activations clear) | Low (black-box evolved behaviors) |
| **Computational cost** | Cheap ($O(Nm)$ forward/backward passes) | Expensive ($O(P \cdot G \cdot S)$ simulations) |

**Hybrid approach**: Use imitation learning to bootstrap neuroevolution
- Train network on human data to convergence
- Use trained brain as seed for entire population in genetic algorithm
- Evolution then refines behaviors beyond human performance
- Often 50% faster convergence than random init

---

## Implementation Details

### Code Organization

```
imitation/
├── src/
│   ├── main.ts              # Entry point; game loop + player controls
│   ├── hud.ts               # UI for recording status, training progress
│   ├── physics.ts           # Rapier physics wrapper
│   └── ai/
│       ├── recorder.ts      # DataRecorder class
│       ├── trainer.ts       # ImitationTrainer class
│       ├── network.ts       # NeuralNetwork (shared with training/)
│       └── sensor.ts        # Sensor raycast system
├── index.html               # Canvas container
├── main.css                 # Styling
├── package.json             # Dependencies (three, rapier, vite)
└── public/
    └── models/ferrari/      # Car 3D model assets
```

### Key Functions

**DataRecorder.recordFrame()**
```typescript
recordFrame(
    carPos: Vector3,        // World position
    carHeading: number,     // Angle in radians
    carSpeed: number,       // m/s along forward direction
    steering: number,       // [-1, 1] user input
    accelForce: number,     // [-2000, 2000] engine force
    trafficMeshes,          // Arrays of obstacle meshes
    wallMeshes
): void
```

**ImitationTrainer.train()**
```typescript
async train(
    epochs: number = 200,
    learningRate: number = 0.005,
    onProgress?: (epoch, loss) => void
): Promise<void>
```

**NeuralNetwork.backpropagate()**
```typescript
static backpropagate(
    network: NeuralNetwork,
    inputs: number[],
    targets: number[],
    learningRate: number = 0.01
): number  // returns MSE loss
```

---

## Example: Training a Custom Dataset

### Scenario
Collect 30,000 samples of defensive driving (slow, cautious) over 15 minutes of gameplay.

### Expected Results
- **Final MSE loss**: ~0.06
- **Steering accuracy**: $R^2 \approx 0.85$ (explains 85% of steering variance)
- **Accel/brake accuracy**: $R^2 \approx 0.78$ (accel less predictable than steering)
- **Deployed behavior**: Perfectly smooth, collision-free, but conservative (rarely overtakes)

### Verification
Export trained brain, load into game as imitation agent. Observe:
- Stays centered in lane ✓
- Maintains 15–25 m/s speed ✓
- Brakes for oncoming traffic ✓
- Rarely initiates overtakes ✗ (not in training data)

---

## Research Extensions

### Inverse Reinforcement Learning (IRL)
Instead of supervised targets, infer human reward function from driving data. Allows agents to adapt to new situations not explicitly shown.

**Reference**: Abbeel & Ng (2004), "Apprenticeship Learning via Inverse RL"

### Data Augmentation
Artificially expand dataset via perturbations:
- Mirror lanes (left ↔ right)
- Scale speeds (2× or 0.5×)
- Add noise to sensor readings
- Rotate heading by 45°

Expected 30–50% reduction in required samples.

### Multi-Task Learning
Train single network on multiple datasets from different drivers. Shared features (lane centering, obstacle avoidance) generalize; specialized outputs (aggressiveness) learned per-driver.

### Behavioral Cloning with Uncertainty
Output distribution over controls rather than point estimates:
$$
P(c \mid s) = \mathcal{N}(\mu_{\text{NN}}(s), \sigma^2)
$$

Allows principled exploration and risk-aware decision making. See Gaussian mixture models (GMM) for richer distributions.

---

## References

- **Backpropagation**: Rumelhart et al. (1986), "Learning Representations by Back-Propagating Errors"
- **Universal Approximation**: Cybenko (1989), "Approximation by Superpositions of a Sigmoidal Function"
- **Imitation Learning**: Bain & Sammut (1999), "A Framework for Behavioural Cloning"
- **Inverse RL**: Abbeel & Ng (2004), "Apprenticeship Learning via Inverse Reinforcement Learning"
- **Practical Deep Learning**: Goodfellow et al. (2016), "Deep Learning" (MIT Press)

---

## See Also

- [TRAINING.md](TRAINING.md) — Neuroevolution approach using genetic algorithms
- [docs/game/physics.md](../game/physics.md) — Vehicle physics & Rapier integration
- [docs/TRAFFIC_CONCEPTS.md](TRAFFIC_CONCEPTS.md) — Traffic behavior modeling
