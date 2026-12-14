import React,{useEffect,useState,useRef,useCallback} from "react";
import dynamic from "next/dynamic";
import Head from "next/head";
import IngestPanel from "../components/IngestPanel";
import ExpandPanel from "../components/ExpandPanel";
import GraphSummary from "../components/GraphSummary";
import LocalGraphAnalyst from "../components/LocalGraphAnalyst";
const GraphVis=dynamic(()=>import("../components/GraphSpace"),{ssr:false});
const API="/engine";
const BACKEND=(process.env.NEXT_PUBLIC_API_BASE||process.env.NEXT_PUBLIC_API_URL||"https://graph-rag-news-explorer.onrender.com").replace(/\/+$/,"");
type Doc={id:string;title:string;url:string;source?:string;published_at?:string;snippet?:string};
type Graph={nodes:any[];edges:any[]};
async function get(path:string,signal:AbortSignal){const r=await fetch(API+path,{cache:"no-store",signal});if(!r.ok)throw Error("HTTP "+r.status);return r.json()}
function safeUrl(value:string){try{const u=new URL(value);return u.protocol==="https:"||u.protocol==="http:"?u.href:undefined}catch{return undefined}}
export default function HomePage(){
 const [health,setHealth]=useState<"checking"|"ready"|"down">("checking");
 const [starting,setStarting]=useState(false);
 const [revision,setRevision]=useState(0);
 const [stats,setStats]=useState<any>(null);
 const [docs,setDocs]=useState<Doc[]>([]);
 const [graph,setGraph]=useState<Graph|null>(null);
 const [session,setSession]=useState<Doc[]|null>(null);
 const sessionRef=useRef<Doc[]|null>(null);
 const [ingesting,setIngesting]=useState(false);
 const [graphBusy,setGraphBusy]=useState(false);
 const [connected,setConnected]=useState(true);
 const initialGraph=useRef(false);
 const graphRequest=useRef<AbortController|null>(null);
 const sessionIds=React.useMemo(()=>session===null?null:session.slice(-60).map(d=>d.id),[session]);
 const [selectedDoc,setSelectedDoc]=useState<string>();
 const [query,setQuery]=useState("");
 const [searching,setSearching]=useState(false);
 const [results,setResults]=useState<Doc[]|null>(null);
 const [error,setError]=useState("");
 const probeActive=useRef(false);
 const probe=useCallback(async(retry=false)=>{
   if(probeActive.current)return;probeActive.current=true;
   setStarting(retry);
   try{
     const deadline=Date.now()+(retry?120000:15000);
     do{
       const c=new AbortController(),timer=setTimeout(()=>c.abort(),12000);
       try{const j=await get("/health",c.signal);if(j.status!=="ok"||j.database_ready!==true)throw Error("Database not verified");setHealth("ready");return}
       catch{if(retry&&Date.now()<deadline)await new Promise(r=>setTimeout(r,3000))}
       finally{clearTimeout(timer)}
     }while(retry&&Date.now()<deadline);
     setHealth("down");
   }finally{probeActive.current=false;setStarting(false)}
 },[]);
 useEffect(()=>{void probe(true);const focus=()=>void probe(true);window.addEventListener("focus",focus);return()=>window.removeEventListener("focus",focus)},[probe]);
 useEffect(()=>{if(health!=="ready")return;const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);Promise.all([get("/admin/recent_docs?limit=30",c.signal),get("/admin/stats",c.signal)]).then(([d,s])=>{setDocs(d.items||[]);setStats(s);setError("")}).catch(e=>{if(!c.signal.aborted)setError("Corpus unavailable: "+e.message)}).finally(()=>clearTimeout(timer));return()=>{clearTimeout(timer);c.abort()}},[health,revision]);
 const loadGraph=useCallback(async(ids:string[],related=connected)=>{
   if(!ids.length)return;
   graphRequest.current?.abort();const c=new AbortController();graphRequest.current=c;
   setGraphBusy(true);const timer=setTimeout(()=>c.abort(),25000);
   try{const r=await fetch(API+"/graph/expand",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({seed_ids:ids.map(id=>id.startsWith("ent:")||id.startsWith("doc:")?id:"doc:"+id),window_days:3650,include_related:related}),signal:c.signal});if(!r.ok)throw Error("Graph HTTP "+r.status);const j=await r.json();if(!c.signal.aborted){setGraph(j);setError("")}}
   catch(e:any){if(graphRequest.current===c)setError("Graph unavailable: "+(c.signal.aborted?"Request timed out":e.message))}
   finally{clearTimeout(timer);if(graphRequest.current===c){graphRequest.current=null;setGraphBusy(false)}}
 },[connected]);
 useEffect(()=>{if(health==="ready"&&session===null&&!initialGraph.current&&docs.length){initialGraph.current=true;void loadGraph(docs.slice(0,3).map(d=>d.id))}},[health,docs,session,loadGraph]);
 function resetView(useCorpus:boolean){graphRequest.current?.abort();setGraphBusy(false);setGraph(null);setResults(null);setQuery("");setSelectedDoc(undefined);setError("");initialGraph.current=false;sessionRef.current=useCorpus?null:[];setSession(sessionRef.current);}
 function ingestionComplete(items:any[]){const fresh:Doc[]=items.map(d=>({id:d.doc_id,title:d.title,url:d.url,source:d.content_kind||"Ingested record",published_at:d.published_at}));const merged=[...new Map([...(sessionRef.current||[]),...fresh].map(d=>[d.id,d])).values()];sessionRef.current=merged;setSession(merged);setSelectedDoc(undefined);setResults(null);setRevision(v=>v+1);void loadGraph(merged.slice(-60).map(d=>d.id))}
 async function openSaved(urls:string[]){
   const c=new AbortController(),timer=setTimeout(()=>c.abort(),25000);
   try{
    const j=await get("/search?q=NASA&limit=50",c.signal);
    const found:Doc[]=(j.items||[]).filter((d:Doc)=>urls.includes(d.url)&&Boolean(d.snippet?.trim()));
    if(!found.length)throw Error("No saved source evidence found. Try fresh ingestion.");
    const merged=[...new Map([...(sessionRef.current||[]),...found].map(d=>[d.id,d])).values()];
    sessionRef.current=merged;setSession(merged);setSelectedDoc(undefined);setResults(null);setError("");
    await loadGraph(merged.slice(-60).map(d=>d.id));return found.length;
   }finally{clearTimeout(timer)}
 }
 async function search(e:React.FormEvent){e.preventDefault();if(query.trim().length<2)return;setSearching(true);setError("");const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);try{const j=await get("/search?q="+encodeURIComponent(query.trim()),c.signal);setResults((j.items||[]).filter((d:Doc)=>sessionIds===null||sessionIds.includes(d.id)))}catch(e:any){setError("Search failed: "+e.message)}finally{clearTimeout(timer);setSearching(false)}}
 const ready=health==="ready";
 return <><Head><title>GraphRAG | News Intelligence Explorer</title><meta name="description" content="Explore news documents, named entities and source-backed relationships."/></Head>
 <main><header><div><span className="eyebrow">RESEARCH WORKSPACE / 01</span><h1>Graph<span>RAG</span></h1><p>News intelligence · document retrieval · knowledge graphs</p></div><a href="https://github.com/AdityaB09/graph-rag-news-explorer" target="_blank" rel="noreferrer">Source code ↗</a></header>
 <section className="connection"><div><strong>{starting?"Starting backend…":ready?"Database connected":health==="checking"?"Checking backend…":"Backend unavailable"}</strong><p className="muted">PostgreSQL keyword retrieval · document–entity graph · OpenSearch not enabled in public demo</p></div><div className="actions"><a href={BACKEND+"/health"} target="_blank" rel="noreferrer">Open backend ↗</a>{!ready&&<button className="primary" disabled={starting} onClick={()=>void probe(true)}>Start backend</button>}</div></section>
 <section className="metrics">{[["Documents",stats?.documents],["Entities",stats?.entities],["Mention links",stats?.doc_entities]].map(([label,value])=><div className="panel" key={label}><span className="muted">{label}</span><h2 className="number">{ready&&value!=null?Number(value).toLocaleString():"—"}</h2></div>)}</section>
 <section className="sessionbar"><div><strong>{session===null?"Saved corpus":session.length?"Current ingestion session":"Fresh session"}</strong><p className="muted">{session===null?"Explore saved articles or start a clean workspace.":session.length?"All "+session.length+" unique session records. Graph shows up to 60 recent session seeds and related saved articles.":"Ingest a topic, RSS feed or URL to build a new graph."}</p></div><div className="actions"><button disabled={ingesting} onClick={()=>resetView(false)}>New session / clear view</button>{session!==null&&<button disabled={ingesting} onClick={()=>resetView(true)}>Browse saved corpus</button>}</div></section>
 <div className="layout"><aside><IngestPanel apiBase={API} ready={ready} onComplete={ingestionComplete} onBusy={setIngesting} onSaved={openSaved}/><ExpandPanel apiBase={API} ready={ready} revision={revision} selectedDoc={selectedDoc} sessionIds={sessionIds} connected={connected} onResult={j=>{graphRequest.current?.abort();setGraphBusy(false);setGraph(j)}}/></aside>
 <div className="workspace"><section className="panel"><div className="sectionhead"><div><h2>Knowledge graph</h2><p className="muted">Explore the 3D research universe. Select a sphere, rotate the camera or expand its neighborhood.</p></div><div className="actions"><button className={connected?"selected":""} aria-pressed={connected} onClick={()=>{setConnected(v=>!v);const ids=(session??docs.slice(0,3)).slice(-60).map(d=>d.id);if(ids.length)void loadGraph(ids,!connected)}}>{connected?"Related articles: on":"Related articles: off"}</button></div></div>{graph?.nodes?.length?<GraphVis data={graph} height={620} onExplore={id=>void loadGraph([id],true)}/>:<div className="empty"><b>{graphBusy?"Building your graph…":"Explore the corpus"}</b><p>Select an entity or run a graph exploration to see actual connections.</p></div>}<GraphSummary data={graph} onExplore={id=>void loadGraph([id],true)}/></section>
 <LocalGraphAnalyst graph={graph}/><section className="panel"><h2>Source evidence</h2><p className="muted">Keyword search over stored article titles and content. Related graph sources are listed in graph insights.</p><form className="actions" onSubmit={search}><input aria-label="Search documents" placeholder="Find a topic or keyword…" value={query} onChange={e=>setQuery(e.target.value)}/><button className="primary" disabled={!ready||searching||query.trim().length<2}>{searching?"Searching…":"Search"}</button>{results!==null&&<button type="button" onClick={()=>setResults(null)}>Recent</button>}</form>{error&&<p role="alert" className="error">{error}</p>}
 <div className="doclist">{(results??session??docs).map(d=><article key={d.id}><a href={safeUrl(d.url)} target="_blank" rel="noreferrer"><strong>{d.title||"Untitled source"}</strong></a><p className="muted">{d.source||"Source"} {d.published_at?" · "+new Date(d.published_at).toLocaleDateString():""}</p>{d.snippet&&<p>{d.snippet}</p>}<button onClick={()=>{setSelectedDoc(d.id);void loadGraph([d.id])}}>Explore this article</button></article>)}{!(results??session??docs).length&&<p className="muted">{ready?"No matching documents. Ingest a news topic or try another keyword.":"Connect the backend to load documents."}</p>}</div></section></div></div>
 <footer>Graph-based retrieval and deterministic graph analytics. Co-mentions indicate shared coverage, not causation.</footer></main>
 <style jsx global>{`
 *{box-sizing:border-box}body{margin:0;background:#f0f4f8;color:#142238;font-family:Inter,system-ui,sans-serif}main{max-width:1680px;margin:auto;padding:32px 24px}header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:24px}h1{font-size:42px;letter-spacing:-2px;margin:4px 0}h1 span{color:#2459cd}h2,h3{margin:0 0 10px}h2{font-size:19px}p{margin:6px 0;line-height:1.5}a{color:#2054bb;text-decoration:none;overflow-wrap:anywhere}a:hover{text-decoration:underline}.eyebrow{font-size:11px;font-weight:800;letter-spacing:2px;color:#536783}.muted{font-size:13px;color:#51627a;overflow-wrap:anywhere}.connection,.panel{background:white;border:1px solid #d9e2ed;border-radius:14px;padding:20px;min-width:0}.connection{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-bottom:16px}.number{font-size:30px;margin:6px 0 0}.layout{display:grid;grid-template-columns:minmax(290px, 330px) minmax(0,1fr);gap:16px}aside,.workspace{display:flex;flex-direction:column;gap:16px;min-width:0}button,input,select{font:inherit;font-size:14px;border:1px solid #c7d3e2;border-radius:8px;background:#fff;color:#142238;padding:9px 11px;min-width:0}button{cursor:pointer;font-weight:600}button:hover:not(:disabled){background:#e9f1ff}button:disabled{opacity:.5;cursor:not-allowed}.primary{background:#2459cd;color:white;border-color:#2459cd}.primary:hover:not(:disabled){background:#1a47ae}.selected{background:#e5efff;border-color:#2459cd;color:#1643a7}input{width:100%}label{display:block;font-size:12px;font-weight:700;margin:12px 0 6px}.tabs,.actions,.chips,.sectionhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.tabs,.actions,.chips{margin:12px 0}.chips{max-height:180px;overflow:auto}.actions input{flex:1;min-width:100px}.sectionhead{justify-content:space-between}.legend{font-size:12px;color:#2459cd}.legend span+span{color:#0891b2}.empty{display:grid;place-content:center;min-height:280px;text-align:center;background:#f3f6fb;border:1px dashed #c7d3e2;border-radius:10px;color:#51627a;margin:12px 0;padding:20px}.doclist{max-height:420px;overflow:auto}.doclist article{padding:14px 0;border-bottom:1px solid #e1e8f1}.doclist article p{overflow-wrap:anywhere}.error{color:#b42318}.notice{color:#17633c}.sessionbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}.node-detail{padding:14px;margin-top:12px;background:#f0f5fc;border-radius:8px;overflow-wrap:anywhere}.graph-canvas:fullscreen{width:100%!important;height:100%!important;background:white!important}footer{padding:24px 0;font-size:12px;color:#51627a} @media(max-width:850px){.layout{grid-template-columns:1fr}main{padding:18px 12px}.connection{align-items:flex-start;flex-direction:column}.panel{padding:14px}}@media(max-width:420px){.metrics{gap:6px}.metrics .panel{padding:10px}.number{font-size:22px}header{align-items:flex-start;flex-direction:column}}
 `}</style></>
}
