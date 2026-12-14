import React,{useEffect,useState} from "react";
type Props={apiBase:string;onResult?:(r:{nodes:any[];edges:any[]})=>void;ready?:boolean;revision?:number;selectedDoc?:string;sessionIds?:string[]|null;connected?:boolean};
export default function ExpandPanel({apiBase,onResult,ready=true,revision=0,selectedDoc,sessionIds=null,connected=true}:Props){
 const [entities,setEntities]=useState<{id:string;label:string;links:number}[]>([]);
 const [selected,setSelected]=useState<string[]>([]);
 const [filter,setFilter]=useState("");
 const [days,setDays]=useState(3650);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 useEffect(()=>{if(!ready)return;const c=new AbortController();fetch(apiBase+"/admin/entities?limit=100",{signal:c.signal,cache:"no-store"}).then(r=>{if(!r.ok)throw Error("Entity list unavailable");return r.json()}).then(j=>setEntities(j.entities||[])).catch(e=>{if(e.name!=="AbortError")setMessage(e.message)});return()=>c.abort()},[apiBase,ready,revision]);
 useEffect(()=>{setSelected(selectedDoc?["doc:"+selectedDoc]:[])},[selectedDoc,sessionIds]);
 async function run(){
   setBusy(true);setMessage("");
   const c=new AbortController(),timer=setTimeout(()=>c.abort(),25000);
   try{const r=await fetch(apiBase+"/graph/expand",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({seed_ids:sessionIds!==null?(selected.length?selected:sessionIds.slice(-60).map(id=>"doc:"+id)):selected,window_days:days,include_related:connected}),signal:c.signal});if(!r.ok)throw Error("Graph request failed (HTTP "+r.status+")");const j=await r.json();onResult?.(j);setMessage(j.nodes?.length?j.nodes.length+" nodes · "+j.edges.length+" relationships":"No matching graph. Try another entity or a wider date range.");}
   catch(e:any){setMessage(e.message||"Graph request failed")}finally{clearTimeout(timer);setBusy(false)}
 }
 return <section className="panel"><h2>Explore relationships</h2><p className="muted">Choose stored entities or a document. With no selection, browse recent articles.</p>
 {sessionIds===null&&<><label htmlFor="entity-filter">Filter entities</label><input id="entity-filter" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Search entities…"/>
 <div className="chips">{entities.filter(e=>e.label.toLowerCase().includes(filter.toLowerCase())).slice(0,20).map(e=><button key={e.id} className={selected.includes(e.id)?"selected":""} onClick={()=>setSelected(v=>v.includes(e.id)?v.filter(x=>x!==e.id):v.length<10?[...v,e.id]:v)}>{e.label} · {e.links}</button>)}</div></>}
 <p className="muted">{selected.length?selected.map(x=>x.startsWith("doc:")?"Selected document":x.slice(4)).join(", "):sessionIds!==null?"Accumulated session seeds":"No seeds selected"}</p>
 <div className="actions"><select aria-label="Time window" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={365}>1 year</option><option value={3650}>10 years</option></select><button onClick={()=>setSelected([])}>Clear seeds</button><button className="primary" disabled={!ready||busy||(sessionIds!==null&&!sessionIds.length)} onClick={run}>{busy?"Retrieving…":"Explore graph"}</button></div>
 {message&&<p role="status">{message}</p>}</section>
}
