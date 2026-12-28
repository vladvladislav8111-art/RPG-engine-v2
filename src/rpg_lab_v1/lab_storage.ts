/** The Lab uses this small transaction interface. The old Deno KV backend and
 * the Google Docs backend both implement it. No legacy runtime keys allowed
 * in the Docs implementation. */
export interface LabAtomic {
 check(...checks:{key:Deno.KvKey;versionstamp:string|null}[]):LabAtomic;
 set(key:Deno.KvKey,value:unknown):LabAtomic;
 delete(key:Deno.KvKey):LabAtomic;
 commit():Promise<Deno.KvCommitResult|Deno.KvCommitError>;
}
export interface LabStorage {
 readonly backend?: "google-docs";
 assertEmptyProject?(projectId:string):Promise<void>;
 assertEmptyArchiveSlots?(projectId:string,fromSlot:number):Promise<void>;
 get<T=unknown>(key:Deno.KvKey):Promise<Deno.KvEntryMaybe<T>>;
 set(key:Deno.KvKey,value:unknown):Promise<Deno.KvCommitResult>;
 list<T=unknown>(selector:{prefix:Deno.KvKey},options?:{
  limit?:number;consistency?:"strong"|"eventual";
 }):AsyncIterable<Deno.KvEntry<T>>;
 atomic():LabAtomic;
}
