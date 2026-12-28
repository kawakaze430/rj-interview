import { useRef, useState } from "react";

export function CohortComparison({endpoint,workspace}:{endpoint:string;workspace:string}){
  const [message,setMessage]=useState("");
  const pending=useRef<AbortController|null>(null);
  return <details className="my-3 rounded border p-3">
    <summary>Compare cohort windows</summary>
    <form onSubmit={async event=>{
      event.preventDefault();
      pending.current?.abort();
      const current=new AbortController();
      pending.current=current;
      const ids=String(new FormData(event.currentTarget).get("cohorts")).trim().split(/[\s,]+/);
      setMessage("Comparing…");
      try{
        const res=await fetch(endpoint+"/compare",{method:"POST",credentials:"same-origin",cache:"no-store",
          headers:{"Content-Type":"application/json"},signal:current.signal,
          body:JSON.stringify({action:"compare",ids,workspace:workspace||undefined})});
        if(!res.ok) throw new Error();
        const {data}=await res.json();
        if(!current.signal.aborted) setMessage(data.suppressed?"Results withheld for privacy.":JSON.stringify(data,null,2));
      }catch{if(!current.signal.aborted) setMessage("Check access, record IDs and baseline versions.");}
    }}>
      <label>Record IDs, earliest first<textarea name="cohorts" required className="block w-full rounded border p-2"/></label>
      <button type="submit" className="my-2 rounded border p-2">Compare drift and yield</button>
    </form>
    <pre role="status" className="whitespace-pre-wrap">{message}</pre>
  </details>;
}
