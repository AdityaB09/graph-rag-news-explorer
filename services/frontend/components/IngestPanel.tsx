import React, { useState, useRef, useEffect } from "react";
type Props = { apiBase: string; ready?: boolean; onComplete?: (docs: any[]) => void };
type Kind = "topic" | "rss" | "url";
const samples = {topic:"NASA space telescope",rss:"https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",url:"https://science.nasa.gov/mission/webb/"};
export default function IngestPanel({apiBase, ready=true, onComplete}: Props) {
 const [kind,setKind]=useState<Kind>("topic");
 const [value,setValue]=useState(samples.topic);
 const [status,setStatus]=useState("");
 const [busy,setBusy]=useState(false);
 const [failed,setFailed]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(){
   if(active.current || !ready || !value.trim())return;
   const c=new AbortController(); active.current=c;
   const timer=setTimeout(()=>c.abort(),180000);
   setBusy(true);setFailed(false);setStatus("Submitting ingestion job…");
   try{
     const response=await fetch(apiBase+"/ingest/"+kind,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[kind==="rss"?"rss_url":kind]:value.trim()}),signal:c.signal});
     if(!response.ok){const e=await response.json().catch(()=>({}));throw Error(e.detail||"Submission failed (HTTP "+response.status+")");}
     const {job_id}=await response.json();
     if(!job_id)throw Error("No job identifier returned");
     while(!c.signal.aborted){
       const r=await fetch(apiBase+"/jobs/"+encodeURIComponent(job_id),{cache:"no-store",signal:c.signal});
       if(!r.ok)throw Error("Job status unavailable (HTTP "+r.status+")");
       const job=await r.json();
       if(job.status==="error")throw Error(job.result?.error||"Ingestion failed");
       if(job.status==="done"){
         const count=job.result?.ingested?.length??0;
         if(!count)throw Error("No usable articles retrieved");
         const items=job.result.ingested;const full=items.filter((d:any)=>d.content_kind==="article").length;setStatus("Completed · "+count+" records ("+full+" full articles, "+(count-full)+" feed records)");onComplete?.(items);return;
       }
       setStatus(job.status==="queued"?"Queued · retrieving sources…":"Processing · "+(job.result?.ingested_so_far??0)+" articles saved");
       await new Promise(resolve=>setTimeout(resolve,2000));
     }
     throw Error("Polling stopped");
   }catch(e:any){setFailed(true);setStatus(c.signal.aborted?"Status check stopped or timed out. The server job may still be running.":e.message||"Ingestion failed");}
   finally{clearTimeout(timer);active.current=null;setBusy(false);}
 }
 return <section className="panel">
   <h2>Ingest news</h2><p className="muted">Collect articles or clearly labeled feed records and extract document–entity mentions.</p>
   <div className="tabs">{(["topic","rss","url"] as Kind[]).map(k=><button key={k} className={kind===k?"selected":""} disabled={busy} onClick={()=>{setKind(k);setValue(samples[k]);setStatus("");}}>{k==="topic"?"Topic":k==="rss"?"RSS feed":"Article URL"}</button>)}</div>
   {kind==="topic"&&<div className="chips" aria-label="Suggested topics">{["NASA space telescope","AI semiconductor supply chain","Climate and energy","Space exploration"].map(t=><button key={t} disabled={busy} className={value===t?"selected":""} onClick={()=>setValue(t)}>{t}</button>)}</div>}
   <label htmlFor="ingest-input">{kind==="topic"?"News topic":kind==="rss"?"Approved RSS feed":"Approved article URL"}</label>
   <input id="ingest-input" value={value} onChange={e=>setValue(e.target.value)} disabled={busy}/>
   <div className="actions"><button className="primary" disabled={!ready||busy||!value.trim()} onClick={run}>{busy?"Processing…":"Start ingestion"}</button>{busy&&<button onClick={()=>active.current?.abort()}>Stop polling</button>}</div>
   <p className="muted">Public demo: approved HTTPS publishers only; up to five feed items per job.</p>
   {status&&<p role="status" className={failed?"error":"notice"}>{status}</p>}
 </section>
}
