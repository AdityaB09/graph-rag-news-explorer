import React,{useState,useRef,useEffect} from "react";
type Kind="topic"|"rss"|"url";
type Task={kind:Kind;value:string};
type Props={apiBase:string;ready?:boolean;onComplete?:(docs:any[])=>void;onBusy?:(busy:boolean)=>void;onSaved?:(urls:string[])=>Promise<number>};
const samples={topic:"James Webb Hubble Roman telescope",rss:"https://www.jpl.nasa.gov/feeds/news/",url:"https://science.nasa.gov/mission/webb/"};
const topics=["James Webb Space Telescope","Hubble and Roman telescopes","NASA exoplanets","AI semiconductor supply chain","Renewable energy and climate change","Earth observation satellites"];
const packs=[
 {name:"Telescope research network",detail:"5 official NASA pages · overlapping missions",urls:["https://science.nasa.gov/mission/webb/","https://science.nasa.gov/mission/hubble/","https://science.nasa.gov/roman-and-webb/","https://science.nasa.gov/roman-and-hubble/","https://science.nasa.gov/universe/observatories/"]},
 {name:"Earth & climate network",detail:"3 official NASA pages · earth science",urls:["https://science.nasa.gov/mission/landsat/","https://science.nasa.gov/earth-science/missions/earth-system-observatory/","https://science.nasa.gov/earth-science/missions/"]}
];
export default function IngestPanel({apiBase,ready=true,onComplete,onBusy,onSaved}:Props){
 const [kind,setKind]=useState<Kind>("topic"),[value,setValue]=useState(samples.topic),[status,setStatus]=useState(""),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[history,setHistory]=useState<string[]>([]);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function openSaved(urls:string[]){
  if(busy||!ready||!onSaved)return;
  setBusy(true);onBusy?.(true);setFailed(false);setStatus("Opening saved source evidence…");
  try{const n=await onSaved(urls);setStatus("Opened "+n+"/"+urls.length+" saved source documents. No publisher requests needed.");setFailed(n!==urls.length)}
  catch(e:any){setFailed(true);setStatus(e.message||"Saved evidence unavailable")}
  finally{setBusy(false);onBusy?.(false)}
 }
 async function run(tasks:Task[]){
  if(active.current||!ready||!tasks.length)return;
  const c=new AbortController();active.current=c;setBusy(true);onBusy?.(true);setFailed(false);let completed=0,saved=0,full=0,feed=0,stored=0;const errors:string[]=[];
  try{
   for(let i=0;i<tasks.length&&!c.signal.aborted;i++){
    const task=tasks[i];const timer=setTimeout(()=>c.abort(),240000);
    try{
     setStatus("Job "+(i+1)+"/"+tasks.length+" · submitting "+task.kind);
     let res:Response|undefined;
     for(let retry=0;retry<4;retry++){
      res=await fetch(apiBase+"/ingest/"+task.kind,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[task.kind==="rss"?"rss_url":task.kind]:task.value}),signal:c.signal});
      if(res.status!==429)break;
      setStatus("Backend busy · retrying");await new Promise(r=>setTimeout(r,4000));
     }
     if(!res?.ok){const j=await res?.json().catch(()=>({}));throw Error(typeof j?.detail==="string"?j.detail:"Request unavailable (HTTP "+res?.status+")")}
     const {job_id}=await res.json();if(!job_id)throw Error("Missing job identifier");
     let done=false;
     while(!c.signal.aborted){
      const r=await fetch(apiBase+"/jobs/"+encodeURIComponent(job_id),{cache:"no-store",signal:c.signal});
      if(!r.ok)throw Error("Job status unavailable (HTTP "+r.status+")");
      const j=await r.json();
      if(j.status==="error")throw Error(j.result?.error||"Source unavailable");
      if(j.status==="done"){
       const items=j.result?.ingested||[];if(!items.length)throw Error("No source records retrieved");
       saved+=items.length;full+=items.filter((d:any)=>d.content_kind==="article").length;feed+=items.filter((d:any)=>String(d.content_kind||"").startsWith("feed")).length;stored+=items.filter((d:any)=>!d.content_kind||d.content_kind==="stored content").length;
       completed++;onComplete?.(items);setHistory(h=>[task.value+" · "+items.length+" records",...h].slice(0,8));done=true;break;
      }
      setStatus("Job "+(i+1)+"/"+tasks.length+" · "+(j.result?.ingested_so_far||0)+" records saved");await new Promise(r=>setTimeout(r,2000));
     }
     if(!done&&!c.signal.aborted)throw Error("Job not completed");
    }catch(e:any){if(!c.signal.aborted){errors.push(task.value+": "+(e.message||"Source unavailable"));setHistory(h=>[task.value+" · unavailable",...h].slice(0,8))}}
    finally{clearTimeout(timer)}
   }
   setFailed(errors.length>0||c.signal.aborted);
   setStatus((c.signal.aborted?"Stopped monitoring; server job may continue. ":"")+completed+"/"+tasks.length+" jobs completed · "+saved+" records ("+full+" full, "+feed+" feed, "+stored+" stored)."+(errors.length?" "+errors.length+" failed: "+errors.join("; "):""));
  }finally{active.current=null;setBusy(false);onBusy?.(false)}
 }
 return <section className="panel"><h2>Build your research network</h2><p className="muted">Open a saved network for interviews, or collect fresh sources. Session records accumulate.</p>
 <h3 style={{fontSize:14}}>Recommended source packs</h3>{packs.map(p=><div key={p.name} style={{padding:10,border:"1px solid #d9e2ed",borderRadius:9,marginBottom:8}}><b>{p.name}</b><p className="muted">{p.detail}</p><div className="actions"><button className="primary" disabled={!ready||busy} onClick={()=>void openSaved(p.urls)}>Open saved network</button><button disabled={!ready||busy} onClick={()=>void run(p.urls.map(value=>({kind:"url",value})))}>Ingest source pack</button></div></div>)}
 <div className="tabs">{(["topic","rss","url"] as Kind[]).map(k=><button key={k} className={kind===k?"selected":""} disabled={busy} onClick={()=>{setKind(k);setValue(samples[k])}}>{k==="topic"?"Topic":k==="rss"?"RSS feed":"Article URL"}</button>)}</div>
 <label htmlFor="ingest-input">{kind==="topic"?"Research topic":kind==="rss"?"Approved RSS feed":"Approved article URL"}</label>
 {kind==="topic"&&<select aria-label="Suggested topics" value={topics.includes(value)?value:""} disabled={busy} onChange={e=>{if(e.target.value)setValue(e.target.value)}}><option value="">Choose a suggested topic</option>{topics.map(t=><option key={t}>{t}</option>)}</select>}
 {kind==="rss"&&<div className="chips">{[["NASA JPL",samples.rss],["BBC Science","https://feeds.bbci.co.uk/news/science_and_environment/rss.xml"]].map(([label,url])=><button key={url} disabled={busy} onClick={()=>setValue(url)}>{label}</button>)}</div>}
 <input id="ingest-input" value={value} onChange={e=>setValue(e.target.value)} disabled={busy}/>
 <div className="actions"><button className="primary" disabled={!ready||busy||!value.trim()} onClick={()=>void run([{kind,value:value.trim()}])}>{busy?"Ingestion active…":"Start ingestion"}</button>{busy&&<button onClick={()=>active.current?.abort()}>Stop monitoring</button>}</div>
 <p className="muted">Approved HTTPS sources only. Feed jobs save up to five records. Publisher access varies; failures are shown and other pack sources continue.</p>
 {status&&<p role="status" className={failed?"error":"notice"} style={{overflowWrap:"anywhere"}}>{status}</p>}
 {history.length>0&&<details><summary>Recent ingestion jobs</summary>{history.map((h,i)=><p key={i} className="muted">{h}</p>)}</details>}</section>
}
