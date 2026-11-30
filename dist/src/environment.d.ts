export type EnvironmentName = 'local' | 'dev' | 'production';
export interface EnvironmentDescriptor {
    environment: EnvironmentName;
    apiOrigin: string;
    connectorOrigin: string;
    targetIdentifier: string;
    podName: string;
    deployHost: string;
    remoteRoot: string;
    requiredSettings: string[];
    deploymentBlockedReason?: string;
}
export declare function readEnvironment(path: string, deployed?: boolean): Promise<EnvironmentDescriptor>;
