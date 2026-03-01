/**
 * ImitationTrainer — Trains a neural network on recorded human driving data.
 * 
 * Uses backpropagation (gradient descent) to minimize the error between
 * the network's predictions and the recorded human control outputs.
 */
import { NeuralNetwork } from './network';
import type { RecordedSample } from './recorder';

export class ImitationTrainer {
    private network: NeuralNetwork | null = null;
    private dataset: RecordedSample[] = [];
    private isTraining = false;
    private currentEpoch = 0;
    private totalEpochs = 0;
    private lastLoss = 0;
    private lossHistory: number[] = [];

    /**
     * Load dataset from recorded samples or parsed JSON.
     */
    loadData(samples: RecordedSample[]): void {
        this.dataset = samples;
        console.log(`[Trainer] Loaded ${samples.length} training samples`);
    }

    /**
     * Load dataset from a JSON file via file input.
     */
    loadFromFile(file: File): Promise<void> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = JSON.parse(e.target?.result as string);
                    if (data.samples && Array.isArray(data.samples)) {
                        this.dataset = data.samples;
                        console.log(`[Trainer] Loaded ${this.dataset.length} samples from file`);
                    }
                    resolve();
                } catch (err) {
                    reject(err);
                }
            };
            reader.onerror = reject;
            reader.readAsText(file);
        });
    }

    /**
     * Train the network on loaded data.
     * Training is done in chunks to avoid blocking the main thread.
     */
    async train(
        epochs: number = 200,
        learningRate: number = 0.005,
        onProgress?: (epoch: number, loss: number) => void
    ): Promise<void> {
        if (this.dataset.length === 0) {
            console.warn('[Trainer] No data loaded');
            return;
        }

        // Create fresh network with same shape as training NN
        this.network = new NeuralNetwork([13, 10, 6, 3]);
        this.isTraining = true;
        this.currentEpoch = 0;
        this.totalEpochs = epochs;
        this.lossHistory = [];

        console.log(`[Trainer] Starting training: ${epochs} epochs, lr=${learningRate}, ${this.dataset.length} samples`);

        // Train in chunks of 10 epochs to keep UI responsive
        const chunkSize = 10;
        for (let start = 0; start < epochs; start += chunkSize) {
            if (!this.isTraining) break;

            const end = Math.min(start + chunkSize, epochs);
            NeuralNetwork.trainBatch(
                this.network,
                this.dataset,
                end - start,
                learningRate,
                (e, loss) => {
                    this.currentEpoch = start + e + 1;
                    this.lastLoss = loss;
                    this.lossHistory.push(loss);
                    if (onProgress) onProgress(this.currentEpoch, loss);
                }
            );

            // Yield to main thread between chunks
            await new Promise(resolve => setTimeout(resolve, 0));
        }

        this.isTraining = false;
        console.log(`[Trainer] Training complete. Final loss: ${this.lastLoss.toFixed(6)}`);
    }

    /**
     * Stop training early.
     */
    stop(): void {
        this.isTraining = false;
    }

    /**
     * Export trained brain as JSON string.
     */
    exportBrain(): string | null {
        if (!this.network) return null;
        return NeuralNetwork.serialize(this.network);
    }

    /**
     * Download trained brain as a JSON file.
     */
    downloadBrain(): void {
        const json = this.exportBrain();
        if (!json) {
            console.warn('[Trainer] No trained network to export');
            return;
        }

        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pretrained_brain_loss${this.lastLoss.toFixed(4)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        console.log('[Trainer] Brain downloaded');
    }

    /**
     * Get current training status.
     */
    getStatus(): {
        isTraining: boolean;
        epoch: number;
        totalEpochs: number;
        loss: number;
        dataSize: number;
        hasNetwork: boolean;
    } {
        return {
            isTraining: this.isTraining,
            epoch: this.currentEpoch,
            totalEpochs: this.totalEpochs,
            loss: this.lastLoss,
            dataSize: this.dataset.length,
            hasNetwork: this.network !== null
        };
    }
}
