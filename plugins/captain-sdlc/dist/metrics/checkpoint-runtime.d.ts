import type { Run } from "../lifecycle.js";
import { type CheckpointGate } from "./checkpoint-observer.js";
export declare function createCheckpointObserver(configFile: string | undefined, authorityRoot: string): {
    gate: (event: CheckpointGate & {
        run: Run;
    }) => Promise<void>;
    task: (run: Run) => Promise<void>;
} | undefined;
