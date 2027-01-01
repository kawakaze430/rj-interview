import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp,readFile,rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { once } from "node:events";
import type { TestContext } from "node:test";

// A real HTTPS connection from the production Next process, limited to loopback.
// Only the child server trusts this short-lived test certificate.
export const receipts=new Set<string>();
export async function driftReceiver(t:TestContext){
  const tmp=await mkdtemp(join(tmpdir(),"rj-drift-"));
  const cert=join(tmp,"local.crt"),key=join(tmp,"local.key");
  t.after(async()=>{await rm(tmp,{recursive:true,force:true});});
  await promisify(execFile)("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1","-out",cert,"-keyout",key]);
  const keys={R07:randomUUID(),R37:randomUUID()};
  const listener=createServer({cert:await readFile(cert),key:await readFile(key)},async(req,res)=>{
    try{
      const service=req.url==="/R07"?"R07":req.url==="/R37"?"R37":null;
      if(!service || req.method!=="POST") throw new Error();
      const parts:Buffer[]=[];
      for await(const chunk of req) parts.push(Buffer.from(chunk));
      const raw=Buffer.concat(parts).toString("utf8"),stamp=String(req.headers["x-r04-timestamp"]);
      const signature=createHmac("sha256",keys[service]).update(stamp+"."+raw).digest("hex");
      if(!Number.isFinite(Number(stamp)) || Math.abs(Date.now()-Number(stamp))>60000 ||
        signature!==req.headers["x-r04-signature"] || /token|members|fingerprints|employee|@/i.test(raw)) throw new Error();
      const data=JSON.parse(raw);
      if(data.id!==req.headers["idempotency-key"] || !data.id.includes(":"+service+":")) throw new Error();
      receipts.add(service+":"+data.key+":"+data.revision+":"+data.action);
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({id:data.id}));
    }catch{res.writeHead(400).end();}
  });
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  const addr=listener.address();
  if(!addr || typeof addr==="string") throw new Error("Missing loopback port.");
  const origin="https://127.0.0.1:"+addr.port;
  return {NODE_EXTRA_CA_CERTS:cert,RJ_R07_DRIFT_KEY:keys.R07,RJ_R37_DRIFT_KEY:keys.R37,
    RJ_R07_DRIFT_URL:origin+"/R07",RJ_R37_DRIFT_URL:origin+"/R37"};
}
