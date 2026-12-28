/** Synthetic server-side integration smoke test. Never targets a real
 * campaign. Three writes, one deliberate stale CAS, complete readback. */
import type {LabStorage} from "./lab_storage.ts";
import {withLabDocsScope} from "./google_docs_storage.ts";
const projectId="labcore-stage";
const key=["rpg-lab-v1","storage_probe",projectId,"probe-v1"];
export async function proveLabDocsStorage(db:LabStorage){
 return withLabDocsScope(async()=>{
  if(db.backend!=="google-docs"||!db.assertEmptyProject)throw Error("LAB_DOCS_PROBE_TARGET_REQUIRED");
  await db.assertEmptyProject(projectId);
  const nonce=crypto.randomUUID();
  const v1={nonce,step:1,unicode:"Сомния🌙",binary:Uint8Array.of(0,127,255)};
  const absent=await db.get(key);
  if(absent.versionstamp!==null)throw Error("LAB_DOCS_PROBE_ALREADY_EXISTS");
  if(!(await db.atomic().check(absent).set(key,v1).commit()).ok)throw Error("LAB_DOCS_PROBE_CONFLICT");
  const one=await db.get<typeof v1>(key);
  if(one.value?.nonce!==nonce||one.value.step!==1||one.value.unicode!==v1.unicode||
     !(one.value.binary instanceof Uint8Array)||one.value.binary.join(",")!=="0,127,255")
   throw Error("LAB_DOCS_PROBE_READBACK");
  if(!(await db.atomic().check(one).set(key,{...v1,step:2}).commit()).ok)
   throw Error("LAB_DOCS_PROBE_CONFLICT");
  if((await db.atomic().check(one).set(key,v1).commit()).ok)
   throw Error("LAB_DOCS_PROBE_STALE_CAS_ACCEPTED");
  const two=await db.get<typeof v1>(key);
  if(two.value?.nonce!==nonce||two.value.step!==2)throw Error("LAB_DOCS_PROBE_READBACK");
  if(!(await db.atomic().check(two).delete(key).commit()).ok)throw Error("LAB_DOCS_PROBE_CLEANUP_CONFLICT");
  if((await db.get(key)).versionstamp!==null)throw Error("LAB_DOCS_PROBE_CLEANUP_FAILED");
  await db.assertEmptyProject(projectId);
  return {ok:true,backend:"google-docs",projectId,readback:true,staleCasRejected:true,cleanupVerified:true,gameplayTouched:false};
 });
}
