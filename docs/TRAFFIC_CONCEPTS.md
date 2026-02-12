# AI Concepts

## 1. Greedy Best-First Search (State Selection)
The agent treats the highway as a discrete state space of four lanes. It uses a **Greedy Search** strategy to maximize its utility function (Current Speed).

- **Implementation**: In the `update` method, the agent checks if its current state (lane) is suboptimal (velocity restricted by a lead car).
- **Greedy Choice**: It evaluates only its immediate neighbors (immediate state transitions) and switches to any state that removes the speed constraint. It does not perform an exhaustive $A^*$ search because the environment is too dynamic for long-term depth-first planning.

## 2. Deterministic Decision Trees (Behavioral Layer)
The driving logic is implemented as a **Sequential Decision Tree**. Each frame, the agent "traverses" this tree to determine its action.

- **Root Node**: Obstacle Detection (`blocked`).
- **Edge High**: If blocked, move to **Lane Evaluation Node**.
- **Internal Node**: Safety Barrier Check (`targetLaneClear`).
- **Terminal Actions**: `MatchSpeed`, `ChangeLane`, or `MaintainCruise`.

This structure is the deterministic equivalent of the structures learned by Random Forest or XGBoost models, providing a perfect baseline for comparative studies between "Hand-Crafted Features" and "Learned Features."

## 3. Relative Velocity Thresholding (RVT)
For safety-critical decisions, the agent uses **RVT** instead of simple distance thresholding.

- **Implementation**: 
  ```typescript
  const relativeSpeed = this.targetSpeed - other.targetSpeed;
  if (relativeSpeed < -5) targetLaneClear = false;
  ```
- **Rationale**: A distance-only check (e.g., "is there a car 30m away?") is insufficient at highway speeds. RVT allows the agent to distinguish between a car that is 30m away but moving at the same speed (Safe) and a car that is 30m away but closing at 15m/s (Dangerous).

## 4. Constraint-Based Optimization
The "smooth" lane changes are an application of **Constraint-Based Optimization**. The agent tries to minimize the error $\Delta x$ (distance to lane center) while simultaneously maintaining its $V_z$ (forward velocity) constraint.

- **Control Loop**:
  ```typescript
  const dx = this.laneX - pos.x;
  x: dx * 3.5 // Proportional gain control
  ```
  This is a simplified **P-Controller** (Proportional Controller), a subset of robotics control theory.

## 5. Symbolic Knowledge Grounding
The agent performs **Knowledge Grounding** by converting raw floating-point physics coordinates into symbolic "Knowledge Items."

- **Process**: Taking an `x` coordinate like `-2.143` and "rounding" it via thresholding to `Lane 1`. This allows the higher-level decision logic to reason about "Lanes" rather than "Coordinate Points," a key concept in symbolic AI.
