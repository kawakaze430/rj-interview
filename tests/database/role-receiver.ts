import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { appendFile,mkdtemp,readFile,rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { once } from "node:events";
import type { TestContext } from "node:test";

// A real HTTPS connection from the production Next process, limited to loopback.
// Only the child server trusts this short-lived test certificate.
type Decision = { sequence:number; active:boolean };
export const received=new Map<string,Decision>();

export async function roleReceiver(t:TestContext,priorCA?:string){
  const tmp=await mkdtemp(join(tmpdir(),"rj-role-"));
  const cert=join(tmp,"local.crt"),key=join(tmp,"local.key");
  t.after(async()=>{await rm(tmp,{recursive:true,force:true});});
  await promisify(execFile)("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1","-out",cert,"-keyout",key]);
  const keys={R18:randomUUID(),R19:randomUUID()};
  const listener=createServer({cert:await readFile(cert),key:await readFile(key)},async(req,res)=>{
    try{
      const service=req.url==="/R18"?"R18":req.url==="/R19"?"R19":null;
      if(!service || req.method!=="POST") throw new Error();
      const parts:Buffer[]=[];
      for await(const chunk of req) parts.push(Buffer.from(chunk));
      const raw=Buffer.concat(parts).toString("utf8"),stamp=String(req.headers["x-r04-timestamp"]);
      const signature=createHmac("sha256",keys[service]).update(stamp+"."+raw).digest("hex");
      if(!Number.isFinite(Number(stamp)) || Math.abs(Date.now()-Number(stamp))>60000 ||
        signature!==req.headers["x-r04-signature"] || /recording|verifiedScore|targetThreshold|gold|kappa|openInternalRoles/.test(raw))
        throw new Error();
      const data=JSON.parse(raw);
      if(data.id!==req.headers["idempotency-key"] || !Number.isSafeInteger(data.sequence)) throw new Error();
      const reference=service==="R18" ? data.workspace+":"+data.trainee+":"+data.track : data.reference;
      const active=service==="R18" ? data.eligible===true : data.action==="UPSERT";
      if(active && (service==="R18" ? !(Date.parse(data.expires)>Date.now()) :
        !data.grant?.badge?.signature || !(Date.parse(data.grant.expires)>Date.now()))) throw new Error();
      if(!received.has(reference) || received.get(reference)!.sequence<data.sequence)
        received.set(reference,{sequence:data.sequence,active});
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({id:data.id}));
    }catch{res.writeHead(400).end();}
  });
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  const addr=listener.address();
  if(!addr || typeof addr==="string") throw new Error("Missing loopback port.");
  const origin="https://127.0.0.1:"+addr.port;
  if(priorCA) await appendFile(cert,"\n"+await readFile(priorCA,"utf8"));
  return {NODE_EXTRA_CA_CERTS:cert,RJ_R18_PANEL_SECRET:keys.R18,RJ_R19_GRAPH_SECRET:keys.R19,
    RJ_R18_PANEL_ENDPOINT:origin+"/R18",RJ_R19_GRAPH_URL:origin+"/R19"};
}
