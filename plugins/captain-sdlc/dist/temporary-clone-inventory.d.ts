import { type WorktreeRegistration } from './worktree-storage.js';
type Identity = {
    dev: string;
    ino: string;
    created: string;
};
type SignedCloneIdentity = {
    id: string;
    root: string;
    owner: {
        registration: WorktreeRegistration;
        outputRoot: string;
    };
    checkout: Identity;
    files: Array<Identity & {
        name: string;
        kind: 'dir' | 'file';
    }>;
    head?: string;
    producer?: {
        scope: string;
        revision: number;
        sha256: string;
    };
};
export type ManagedCloneMeasurement = {
    root: string;
    bytes: number | null;
    disposition: 'retained';
    complete: boolean;
    measurement: 'logical';
    allocatedBytes: null;
    reason: string;
};
export declare function cloneRegistrationNamespace(registration: WorktreeRegistration): string;
export declare function enrollManagedClone(dataRoot: string, registration: WorktreeRegistration, selection: {
    path: string;
    head: string;
    outputRoot: string;
}, producer: NonNullable<SignedCloneIdentity['producer']>, assertOwner: () => Promise<void>): Promise<void>;
export declare function measureManagedClone(dataRoot: string, registration: WorktreeRegistration, root: string, options?: {
    maxEntries?: number;
}): Promise<ManagedCloneMeasurement | undefined>;
export {};
