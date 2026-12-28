/** Per-request control overlay. Concurrent requests never mutate global env config. */
import {AsyncLocalStorage} from "node:async_hooks";
export type RuntimeControlOverlay={
 runtimeMaintenance:boolean;runtimeControl:Record<string,unknown>|null;
 rpgLabStorage?:"google-docs";rpgLabDocsMap?:string;rpgLabDocsArchiveMap?:string;
 rpgLabCheckpointMap?:string;rpgLabDocsMigrationEnabled?:boolean;
 rpgLabAutonomous?:boolean;rpgLabRequireDocsForNew?:boolean;rpgLabNewDocsMap?:string;rpgLabNewDocsArchiveMap?:string;legacyRuntimeDisabled?:boolean;
 allowWrites?:boolean;allowRawCommits?:boolean;
};
const scope=new AsyncLocalStorage<RuntimeControlOverlay>();
export function withRuntimeControl<T>(overlay:RuntimeControlOverlay,work:()=>T):T{return scope.run(overlay,work);}
export function runtimeControlValue(key:PropertyKey):unknown{
 const control=scope.getStore();return control&&typeof key==="string"&&Object.hasOwn(control,key)?control[key as keyof RuntimeControlOverlay]:undefined;
}
