/**
 * Neural Network for Neuroevolution (Genetic Algorithm)
 * 
 * A simple Feed-Forward MLP that maps sensor inputs to driving outputs.
 * Designed to be serializable (export/import weights as JSON).
 */

export class NeuralNetwork {
    levels: Level[];

    constructor(neuronCounts: number[]) {
        this.levels = [];
        for (let i = 0; i < neuronCounts.length - 1; i++) {
            this.levels.push(new Level(neuronCounts[i], neuronCounts[i + 1]));
        }
    }

    static feedForward(givenInputs: number[], network: NeuralNetwork): number[] {
        let outputs = Level.feedForward(givenInputs, network.levels[0]);
        for (let i = 1; i < network.levels.length; i++) {
            outputs = Level.feedForward(outputs, network.levels[i]);
        }
        return outputs;
    }

    /**
     * Mutate the network weights/biases by a given amount.
     * amount=1 means fully random, amount=0 means no change.
     */
    static mutate(network: NeuralNetwork, amount: number = 0.1): void {
        network.levels.forEach(level => {
            for (let i = 0; i < level.biases.length; i++) {
                level.biases[i] = lerp(level.biases[i], Math.random() * 2 - 1, amount);
            }
            for (let i = 0; i < level.weights.length; i++) {
                for (let j = 0; j < level.weights[i].length; j++) {
                    level.weights[i][j] = lerp(level.weights[i][j], Math.random() * 2 - 1, amount);
                }
            }
        });
    }

    /**
     * Crossover: produce a child from two parents by randomly picking weights from each.
     */
    static crossover(a: NeuralNetwork, b: NeuralNetwork): NeuralNetwork {
        const child = NeuralNetwork.clone(a);
        for (let l = 0; l < child.levels.length; l++) {
            for (let i = 0; i < child.levels[l].biases.length; i++) {
                if (Math.random() < 0.5) {
                    child.levels[l].biases[i] = b.levels[l].biases[i];
                }
            }
            for (let i = 0; i < child.levels[l].weights.length; i++) {
                for (let j = 0; j < child.levels[l].weights[i].length; j++) {
                    if (Math.random() < 0.5) {
                        child.levels[l].weights[i][j] = b.levels[l].weights[i][j];
                    }
                }
            }
        }
        return child;
    }

    /**
     * Backpropagation: train network on a single (inputs, targets) pair.
     * Uses tanh derivative: d/dx tanh(x) = 1 - tanh²(x).
     * Returns MSE loss for this sample.
     */
    static backpropagate(
        network: NeuralNetwork,
        inputs: number[],
        targets: number[],
        learningRate: number = 0.01
    ): number {
        // ====== FORWARD PASS (store activations) ======
        const activations: number[][] = [inputs];
        let current = inputs;
        for (const level of network.levels) {
            current = Level.feedForward(current, level);
            activations.push([...current]);
        }

        const outputLayer = network.levels[network.levels.length - 1];
        const outputAct = activations[activations.length - 1];

        // MSE loss
        let loss = 0;
        for (let i = 0; i < targets.length; i++) {
            loss += (outputAct[i] - targets[i]) ** 2;
        }
        loss /= targets.length;

        // ====== BACKWARD PASS ======
        // Output layer deltas: dL/dout * tanh'(pre_activation)
        // tanh'(x) = 1 - tanh(x)², and tanh(x) = output
        let deltas: number[] = new Array(outputLayer.outputs.length);
        for (let i = 0; i < deltas.length; i++) {
            const out = outputAct[i];
            const error = out - targets[i]; // dL/dout for MSE
            const tanhDeriv = 1 - out * out;  // tanh'
            deltas[i] = error * tanhDeriv;
        }

        // Propagate backwards through layers
        for (let l = network.levels.length - 1; l >= 0; l--) {
            const level = network.levels[l];
            const layerInput = activations[l]; // inputs to this layer

            // Compute deltas for previous layer (before updating weights)
            let prevDeltas: number[] | null = null;
            if (l > 0) {
                const prevLevel = network.levels[l - 1];
                prevDeltas = new Array(prevLevel.outputs.length).fill(0);
                for (let j = 0; j < prevLevel.outputs.length; j++) {
                    let sum = 0;
                    for (let k = 0; k < level.outputs.length; k++) {
                        sum += level.weights[j][k] * deltas[k];
                    }
                    const prevOut = activations[l][j];
                    prevDeltas[j] = sum * (1 - prevOut * prevOut); // tanh'
                }
            }

            // Update weights and biases
            for (let i = 0; i < level.inputs.length; i++) {
                for (let j = 0; j < level.outputs.length; j++) {
                    level.weights[i][j] -= learningRate * deltas[j] * layerInput[i];
                }
            }
            for (let j = 0; j < level.biases.length; j++) {
                level.biases[j] -= learningRate * deltas[j];
            }

            if (prevDeltas) deltas = prevDeltas;
        }

        return loss;
    }

    /**
     * Train on a batch of samples for multiple epochs.
     * Returns array of average loss per epoch.
     */
    static trainBatch(
        network: NeuralNetwork,
        dataset: { inputs: number[]; targets: number[] }[],
        epochs: number = 100,
        learningRate: number = 0.01,
        onEpoch?: (epoch: number, loss: number) => void
    ): number[] {
        const losses: number[] = [];

        for (let e = 0; e < epochs; e++) {
            // Shuffle dataset each epoch
            const shuffled = [...dataset].sort(() => Math.random() - 0.5);

            let totalLoss = 0;
            for (const sample of shuffled) {
                totalLoss += NeuralNetwork.backpropagate(
                    network, sample.inputs, sample.targets, learningRate
                );
            }

            const avgLoss = totalLoss / shuffled.length;
            losses.push(avgLoss);

            if (onEpoch) onEpoch(e, avgLoss);
        }

        return losses;
    }

    static clone(network: NeuralNetwork): NeuralNetwork {
        const nn = new NeuralNetwork([]);
        nn.levels = network.levels.map(level => Level.clone(level));
        return nn;
    }

    /**
     * Serialize to JSON string for export/save.
     */
    static serialize(network: NeuralNetwork): string {
        return JSON.stringify({
            levels: network.levels.map(l => ({
                inputCount: l.inputs.length,
                outputCount: l.outputs.length,
                weights: l.weights,
                biases: l.biases
            }))
        });
    }

    /**
     * Deserialize from JSON string.
     */
    static deserialize(json: string): NeuralNetwork {
        const data = JSON.parse(json);
        const nn = new NeuralNetwork([]);
        nn.levels = data.levels.map((d: any) => {
            const level = new Level(d.inputCount, d.outputCount);
            level.weights = d.weights;
            level.biases = d.biases;
            return level;
        });
        return nn;
    }
}

class Level {
    inputs: number[];
    outputs: number[];
    biases: number[];
    weights: number[][];

    constructor(inputCount: number, outputCount: number) {
        this.inputs = new Array(inputCount);
        this.outputs = new Array(outputCount);
        this.biases = new Array(outputCount);
        this.weights = [];

        for (let i = 0; i < inputCount; i++) {
            this.weights[i] = new Array(outputCount);
        }

        Level.randomize(this);
    }

    private static randomize(level: Level): void {
        for (let i = 0; i < level.inputs.length; i++) {
            for (let j = 0; j < level.outputs.length; j++) {
                level.weights[i][j] = Math.random() * 2 - 1;
            }
        }

        for (let i = 0; i < level.biases.length; i++) {
            level.biases[i] = Math.random() * 2 - 1;
        }
    }

    static feedForward(givenInputs: number[], level: Level): number[] {
        for (let i = 0; i < level.inputs.length; i++) {
            level.inputs[i] = givenInputs[i];
        }

        for (let i = 0; i < level.outputs.length; i++) {
            let sum = 0;
            for (let j = 0; j < level.inputs.length; j++) {
                sum += level.inputs[j] * level.weights[j][i];
            }
            // Tanh activation (smooth, centered around 0 — perfect for steering)
            level.outputs[i] = Math.tanh(sum + level.biases[i]);
        }

        return level.outputs;
    }

    static clone(level: Level): Level {
        const l = new Level(level.inputs.length, level.outputs.length);
        l.biases = [...level.biases];
        l.weights = level.weights.map(row => [...row]);
        return l;
    }
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}
