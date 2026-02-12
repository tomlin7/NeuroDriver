# Traffic AI

## 1. Perception and Spatial Occupancy Scanning

The AI's perception layer is based on **Temporal-Spatial Occupancy Scanning**. Instead of processing raw sensor data, the agent operates on a localized coordinate system to evaluate the occupancy of specific lanes.

### Algorithm: Spatial Lane Scanning
- **Inputs**: Global vehicle vector $\mathbf{v}$, Neighbor vehicle set $N$.
- **Logic**: For each vehicle $n \in N$, calculate the relative distance $d = |z_v - z_n|$ and lateral deviation $\Delta x = |x_v - x_n|$.
- **Thresholding**: A lane is marked as "occupied" if $\Delta x < \tau_{lane}$ and $d < \tau_{scan}$, where $\tau_{lane}$ is the lane width tolerance and $\tau_{scan}$ is the lookup horizon (typically 40m).

## 2. Decision Logic and Behavioral Planning

The behavioral layer utilizes a **Heuristic Decision Tree** to manage state transitions. The primary goal is velocity maximization within safety constraints.

### Algorithm: Greedy Overtaking Heuristic
1. **Detection**: Identify if the current lane's occupancy horizon is restricted by a slower agent.
2. **Evaluation**: Scan adjacent lanes for available temporal gaps.
3. **Execution**: If a gap exists and a safety check (Section 3) passes, trigger a transition to state `LANE_CHANGE`.

## 3. Predictive Safety: Relative Velocity Thresholding (RVT)

To handle high-speed environments, the system implements **Relative Velocity Thresholding (RVT)** for rear-hemisphere approach detection.

### Mathematical Formulation
The safety condition for a lane change is defined by:
$$S = \begin{cases} 1 & \text{if } d_{rear} > \tau_{min} \text{ AND } \dot{d}_{relative} > \tau_{v} \\ 0 & \text{otherwise} \end{cases}$$
Where:
- $d_{rear}$ is the distance to the approaching agent.
- $\dot{d}_{relative}$ is the relative closing velocity.
- $\tau_{min}$ is the static blind-spot buffer (15m).
- $\tau_{v}$ is the dynamic approach speed threshold (8m/s).

## 4. Adaptive Speed Synchronization

When an agent is restricted by environmental bounds (e.g., all adjacent lanes occupied), it enters a **Synchronous Following State**. The agent matching algorithm ensures the follower's velocity $V_f$ asymptotically approaches the leader's velocity $V_l$ minus a safety delta $\epsilon$:
$$V_f \to V_l - \epsilon$$

## 5. Future Research: Reinforcement Learning Integration

The current heuristic framework provides the baseline "Safety Layer." Future work involves replacing the heuristic decision tree with a **Deep Q-Network (DQN)** or **Proximal Policy Optimization (PPO)** agent. In this hybrid model:
- The ML agent provides the "Desire Path" (lane choice and speed).
- The RVT algorithm acts as a deterministic "Safety Governor" to override dangerous actions.
