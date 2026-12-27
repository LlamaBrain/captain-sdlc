import { type PortableMetricsExportOptions } from "./portable.js";
/** Publish the manifest last, so local readers only discover a completed pair. */
export declare function writePortableMetrics(directory: string, options: PortableMetricsExportOptions): Promise<{
    manifest: {
        sha256: string;
        byteLength: number;
    };
    bundle: {
        sha256: string;
        byteLength: number;
    };
}>;
