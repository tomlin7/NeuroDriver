# NeuroDriver: Advanced Traffic & Autonomous Agent Simulation

A high-fidelity, physics-based 3D traffic simulation and autonomous driving system. This project serves as a testing ground for heuristic-based traffic AI, imitation learning, and deep reinforcement learning agents.

### Neural Network 
- **Imitation Learning**: Capability to record human driving sessions and train neural networks to replicate driving styles.
- **Neuroevolution**: Training loops for perfecting agent behavior through iterative weight optimization.
- **Sensory Input Layer**: Multi-channel sensor arrays providing distance, velocity, and orientation data to the AI brains.

### Intelligent Traffic System
- **Temporal-Spatial Occupancy Scanning**: Agents perceive their environment through localized coordinate systems, evaluating lane availability and dynamic obstacles.
- **Predictive Safety (RVT)**: Implements Relative Velocity Thresholding to manage high-speed lane changes and rear-hemisphere approach detection.
- **Adaptive Speed Sync**: Naturalistic car-following behavior that asymptotically matches lead vehicle velocity.
- **Heuristic Decision Trees**: Robust baseline steering and acceleration logic designed for safety and efficiency.

## Getting Started

### Prerequisites
- [Bun](https://bun.sh/)/Node installed on your machine.

### Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/tomlin7/NeuroDriver.git
   cd NeuroDriver
   ```

2. Choose a project to run:

   - **Imitation Learning**:
     ```bash
     cd imitation
     bun install
     bun dev
     ```

   - **Training Environment**:
     ```bash
     cd training
     bun install
     bun dev
     ```

   - **The Game (Production) - WIP**:
     ```bash
     cd game
     bun install
     bun dev
     ```

## ⌨️ Game Controls

| Key | Action |
| --- | --- |
| `W` / `↑` | Accelerate |
| `S` / `↓` | Reverse |
| `A` / `←` | Steer Left |
| `D` / `→` | Steer Right |
| `Space` | Brake |
| `Q` | Left Indicator |
| `E` | Right Indicator |
| `H` | Hazard Lights |
| `R` | Reset Car |
| `V` | Toggle View Mode |
| `L` | Record / Stop Recording |
| `K` | Download Collected Data |
| `T` | Toggle Training Panel |
| `Mouse Drag` | Look Around |
| `Mouse Scroll` | Zoom In/Out |


## 📂 Project Structure

- `/game`: The core 3D simulation and traffic engine.
- `/training`: Environment for training neural network-based agents.
- `/imitation`: Tools for recording and replaying behavior for imitation learning.
- `/docs`: Detailed documentation on [Traffic AI](./docs/TRAFFIC.md) and concepts.

## Hand-Crafted vs. Learned Features

NeuroDriver is designed to facilitate the comparison between deterministic, hand-crafted heuristics and learned behavior:
- **Hand-Crafted**: Symbolic knowledge grounding and proportional control (P-Controllers) for lane centering.
- **Learned**: Deep Q-Learning and Imitation Learning via multi-layered perceptrons.
- **Hybrid**: Deterministic safety governors (RVT) acting as a shield for stochastic neural explorations.


---

*Built for the future of AI and autonomous driving*
