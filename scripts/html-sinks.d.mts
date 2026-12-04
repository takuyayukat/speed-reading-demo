export declare const SINK_PATTERN: RegExp;
export declare function findHtmlSinks(source: string): { line: number; match: string }[];
export declare function listSourceFiles(dir: string): string[];
export declare function scanDirs(paths: string[]): { file: string; line: number; match: string }[];
