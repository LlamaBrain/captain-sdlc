export declare function readWindowsAcl(file: string): Promise<string>;
/** MoveFileW refuses an existing destination, including an empty directory. */
export declare function moveWindowsDirectoryNoReplace(source: string, destination: string): Promise<void>;
