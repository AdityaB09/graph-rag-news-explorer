// pages/index.tsx
import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";

// Client-only components
const IngestPanel = dynamic(() => import("../components/IngestPanel"), { ssr: false });
const ExpandPanel = dynamic(() => import("../components/ExpandPanel"), { ssr: false });
const GraphVis = dynamic(() => import("../components/GraphVis"), { ssr: false });
const GraphSummary = dynamic(() => import("../components/GraphSummary"), { ssr: false });

type Health = { status: "ok"; search_enabled?: boolean; database_ready?: boolean };
type RecentDoc = {
  id: string;
  title: string;
  url: string;
  source: string;
  published_at: string | null;
};

const BACKEND = (process.env.NEXT_PUBLIC_API_BASE || process.env.NEXT_PUBLIC_API_URL || "https://graph-rag-news-explorer.onrender.com").replace(/\/+$/, "");
const API = "/engine";

const btn: React.CSSProperties = {
  appearance: "none",
  border: "1px solid #ddd",
  background: "#fff",
  borderRadius: 6,
  padding: "8px 12px",
  cursor: "pointer",
};
const btnPrimary: React.CSSProperties = {
  ...btn,
  background: "#2f6df6",
  color: "#fff",
  borderColor: "#2f6df6",
};

function RecentDocsPanel({ limit = 50 }: { limit?: number }) {
  const [items, setItems] = useState<RecentDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const r = await fetch(`${API}/admin/recent_docs?limit=${limit}`, { cache: "no-store" });
        if (!r.ok) throw new Error(`recent_docs error: ${r.status}`);
        const json = await r.json();
        setItems(Array.isArray(json?.items) ? json.items : []);
      } catch (e: any) {
        setErr(e?.message || "Failed to load recent docs");
      } finally {
        setLoading(false);
      }
    })();
  }, [limit]);

  return (
    <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 16 }}>
      <h2 style={{ marginTop: 0 }}>Recent Documents</h2>
      {loading && <div>Loading…</div>}
      {err && <div style={{ color: "#b00020" }}>Error: {err}</div>}
      {!loading && !err && (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {items.map((d) => (
            <li key={d.id} style={{ marginBottom: 8 }}>
              <a href={d.url} target="_blank" rel="noreferrer">
                {d.title || d.url}
              </a>{" "}
              <small style={{ color: "#666" }}>
                — {d.source || "unknown"}
                {d.published_at ? ` · ${new Date(d.published_at).toLocaleString()}` : ""}
              </small>
            </li>
          ))}
          {items.length === 0 && <li>No documents yet.</li>}
        </ul>
      )}
    </div>
  );
}

export default function HomePage() {
  const [health, setHealth] = useState<"ok" | "down" | "loading">("loading");
  const [connecting,setConnecting]=useState(false);
  const [revision,setRevision]=useState(0);
  const [searchEnabled, setSearchEnabled] = useState<boolean | null>(null);
  const [query,setQuery]=useState("");
  const [hits,setHits]=useState<RecentDoc[]>([]);
  const [searchState,setSearchState]=useState("");
  async function search(){
    if(query.trim().length<2)return;
    setSearchState("Searching…");
    try{
      const r=await fetch(API+"/search?q="+encodeURIComponent(query.trim()),{signal:AbortSignal.timeout(15000)});
      if(!r.ok)throw Error("Search unavailable");
      const j=await r.json();setHits(j.items||[]);setSearchState(j.items?.length?j.items.length+" matching documents":"No matching documents");
    }catch{setHits([]);setSearchState("Search failed. Retry after connecting the backend.")}
  }
  const [expandData, setExpandData] = useState<{ nodes: any[]; edges: any[] } | null>(null);

  useEffect(() => {
    let mounted=true;
    const probe=async()=>{
      if(connecting)return;
      const c=new AbortController(),timer=setTimeout(()=>c.abort(),12000);
      try{
        const r=await fetch(API+"/health",{cache:"no-store",signal:c.signal});
        if(!r.ok)throw Error("Not ready");
        const j=(await r.json()) as Health;
        if(j.status!=="ok")throw Error("Not ready");
        if(mounted){
          setHealth("ok");
          setSearchEnabled(!["1","true"].includes((process.env.NEXT_PUBLIC_SEARCH_DISABLED||"").toLowerCase())&&j.search_enabled===true);
        }
      }catch{if(mounted){setHealth("down");setSearchEnabled(false)}}
      finally{clearTimeout(timer)}
    };
    void probe();
    const focus=()=>void probe();
    window.addEventListener("focus",focus);
    return()=>{mounted=false;window.removeEventListener("focus",focus)};
  }, [connecting]);

  async function connectEngine(){
    if(connecting)return;
    setConnecting(true);
    const deadline=Date.now()+120000;
    try{
      while(Date.now()<deadline){
        const c=new AbortController();
        const timer=setTimeout(()=>c.abort(),15000);
        try{
          const r=await fetch(API+"/health",{cache:"no-store",signal:c.signal});
          if(!r.ok)throw Error("Not ready");
          const j=await r.json();
          if(j.status!=="ok")throw Error("Not ready");
          setHealth("ok");
          setSearchEnabled(!["1","true"].includes((process.env.NEXT_PUBLIC_SEARCH_DISABLED||"").toLowerCase())&&j.search_enabled===true);
          setRevision(v=>v+1);return;
        }catch{await new Promise(r=>setTimeout(r,3000))}
        finally{clearTimeout(timer)}
      }
      setHealth("down");
    }finally{setConnecting(false)}
  }

  return (
    <div
      style={{
        padding: 20, maxWidth: 1440, margin: "0 auto", color:"#172b4d", background:"#f5f7fb", minHeight:"100vh",
        fontFamily:
          "Inter, system-ui, -apple-system, Segoe UI, Roboto, Ubuntu, Cantarell, Noto Sans, Helvetica, Arial",
      }}
    >
      <header style={{marginBottom:24}}><small style={{fontWeight:700,letterSpacing:2,color:"#2563eb"}}>NEWS INTELLIGENCE / RESEARCH WORKSPACE</small><h1 style={{fontSize:"clamp(28px,4vw,44px)",margin:"8px 0"}}>Graph-RAG News Explorer</h1><p style={{color:"#536780",maxWidth:720}}>Collect public news, retrieve connected entities and inspect the evidence behind shared coverage.</p></header>
      <section style={{padding:16,border:"1px solid #e5e7eb",borderRadius:10,marginBottom:16,display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,background:"#f8fafc"}}><strong role="status">{connecting?"Starting backend…":health==="ok"?"Backend connected":health==="loading"?"Checking backend…":"Backend unavailable"}</strong><a href={BACKEND+"/health"} target="_blank" rel="noopener noreferrer" style={{color:"#2f6df6",textDecoration:"underline"}}>Open backend ↗</a>{health!=="ok"&&<button style={btnPrimary} disabled={connecting} onClick={connectEngine}>{connecting?"Connecting…":"Start backend"}</button>}</section>
      <div style={{ marginBottom: 8 }}>
        <b>API:</b>{" "}
        <span style={{ color: health === "ok" ? "#0a7a0a" : "#b00020" }}>
          {health === "loading" ? "checking..." : health}
        </span>
        {" · "}
        <b>Graph engine:</b>{" "}
        <span style={{ color: health === "ok" ? "#0a7a0a" : "#666" }}>
          {health === "ok" ? "available" : health === "loading" ? "checking..." : "connect to start"}
        </span>
        <span> · Indexed search: {searchEnabled === true ? "available" : "not configured"}</span>
      </div>

      <section style={{background:"white",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginBottom:20}}><h2 style={{marginTop:0}}>Search stored news</h2><form onSubmit={e=>{e.preventDefault();void search()}} style={{display:"flex",gap:8,flexWrap:"wrap"}}><input aria-label="Search stored news" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search article titles or text" style={{flex:"1 1 200px",padding:10}}/><button style={btnPrimary} disabled={health!=="ok"||searchState==="Searching…"}>Search</button></form><p role="status">{searchState}</p>{hits.map(d=><article key={d.id} style={{padding:"8px 0"}}><a href={d.url} target="_blank" rel="noreferrer">{d.title||d.url}</a><button style={{...btn,marginLeft:8}} onClick={async()=>{try{const r=await fetch(API+"/graph/expand",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({seed_ids:["doc:"+d.id],window_days:3650}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error();setExpandData(await r.json())}catch{setSearchState("Graph retrieval failed")}}}>Explore graph</button></article>)}</section>
      {/* Two columns: LEFT = ingest + admin + GRAPH ; RIGHT = expand + summary (or recent docs fallback) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 460px), 1fr))", gap: 24 }}>
        {/* LEFT column */}
        <div style={{ display: "grid", gridTemplateRows: "auto 1fr", gap: 16 }}>
          <IngestPanel apiBase={API} disabled={health!=="ok"} onComplete={()=>setRevision(v=>v+1)} />
          {/* Administrative controls are not exposed in the public dashboard. */}
          <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 16, minHeight: 420 }}>
            <h2 style={{marginTop:0}}>Knowledge graph</h2><small>Blue: documents · Cyan: entities · Scroll to zoom, drag to explore</small>{!expandData?.nodes.length&&<p style={{color:"#64748b"}}>Choose a stored entity or article to explore its connections.</p>}<GraphVis apiBase={API} data={expandData} />
          </div>
        </div>

        {/* RIGHT column */}
        <div style={{ display: "grid", gridTemplateRows: "auto auto", gap: 16 }}>
          {/* When search is disabled (e.g., OpenSearch missing in prod), show recent docs instead of the expand UI */}
          {health !== "ok" ? (
            <>
              <RecentDocsPanel key={revision} limit={50} />
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 16 }}>
                <div style={{ color: "#666" }}>
                  Connect the backend to explore the graph.
                </div>
              </div>
            </>
          ) : (
            <>
              <ExpandPanel apiBase={API} onResult={result=>setExpandData({nodes:(result.nodes||[]).map((n:any)=>({...n,type:n.type==="ent"?"entity":n.type})),edges:result.edges||[]})} />
              <RecentDocsPanel key={revision} limit={50} />
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 16 }}>
                <GraphSummary data={expandData} />
              </div>
            </>
          )}
        </div>
      </div>
      <style jsx global>{`body {margin:0;background:#f5f7fb} *{box-sizing:border-box} input,select{min-width:0;max-width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px} button:disabled{opacity:.55;cursor:not-allowed!important} a{color:#2563eb;overflow-wrap:anywhere} section{flex-wrap:wrap}`}</style>
    </div>
  );
}
