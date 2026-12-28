import { config } from "./src/config.ts";
import { handleHttpRequest } from "./src/http.ts";

import {managedProduction} from "./src/rpg_lab_v1/runtime_control_manifest.ts";
import {runManagedRuntime} from "./src/rpg_lab_v1/runtime_control.ts";
// Only the production timeline can discover the private manifest or run work.
// Preview branches remain isolated and cannot migrate production projects.
const managed=managedProduction(Deno.env.get("DENO_TIMELINE")??"",Deno.env.get("DENO_DEPLOY")??"");
Deno.serve({ port: config.port },managed?runManagedRuntime(handleHttpRequest):handleHttpRequest);

