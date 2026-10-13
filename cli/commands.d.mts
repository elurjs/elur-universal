export interface CliCommand {
    cmd: string;
    fn: string;
    estado: string;
    sub?: string[];
    scripts?: string[];
}
export declare const CLI_COMMANDS: CliCommand[];
