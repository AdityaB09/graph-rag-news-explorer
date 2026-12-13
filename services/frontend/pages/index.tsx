// pages/index.tsx
import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";

// Client-only components
const IngestPanel = dynamic(() => import("../components/IngestPanel"), { ssr: false });
const ExpandPanel = dynamic(() => import("../components/ExpandPanel"), { ssr: false });
const GraphVis = dynamic(() => import("../components/GraphVis"), { ssr: false });
const GraphSummary = dynamic(() => import("../components/GraphSummary"), { ssr: false });

type Health = { status: "ok"; search_enabled?: boolean };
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
  const [expandData, setExpandData] = useState<{ nodes: any[]; edges: any[] } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${API}/health`, { cache: "no-store" });
        if (!r.ok) throw new Error("health not ok");
        const json = (await r.json()) as Health;
        setHealth(json.status === "ok" ? "ok" : "down");

        // Allow an env override to force-disable search on Vercel:
        const envDisable =
          (process.env.NEXT_PUBLIC_SEARCH_DISABLED || "").toString().trim() === "1" ||
          (process.env.NEXT_PUBLIC_SEARCH_DISABLED || "").toString().toLowerCase() === "true";

        if (envDisable) {
          setSearchEnabled(false);
        } else if (typeof json.search_enabled === "boolean") {
          setSearchEnabled(json.search_enabled);
        } else {
          // default to true locally, false on serverless if you prefer:
          setSearchEnabled(false);
        }
      } catch {
        setHealth("down");
        setSearchEnabled(false);
      }
    })();
  }, []);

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
        padding: 20,
        fontFamily:
          "Inter, system-ui, -apple-system, Segoe UI, Roboto, Ubuntu, Cantarell, Noto Sans, Helvetica, Arial",
      }}
    >
      <section style={{padding:16,border:"1px solid #c5d4cb",borderRadius:10,marginBottom:16,display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,background:"#edf5ef"}}><strong role="status">{connecting?"Connecting to analysis engine…":health==="ok"?"Analysis engine connected":"Analysis engine"}</strong><a href={BACKEND+"/health"} target="_blank" rel="noopener noreferrer" style={{color:"#14532d",textDecoration:"underline"}}>Open backend ↗</a>{health!=="ok"&&<button style={btnPrimary} disabled={connecting} onClick={connectEngine}>{connecting?"Connecting…":"Start backend"}</button>}</section>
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
        {searchEnabled === true && <span> · Indexed search available</span>}
      </div>

      {/* Two columns: LEFT = ingest + admin + GRAPH ; RIGHT = expand + summary (or recent docs fallback) */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24 }}>
        {/* LEFT column */}
        <div style={{ display: "grid", gridTemplateRows: "auto auto 1fr", gap: 16 }}>
          <IngestPanel apiBase={API} />
          {/* Administrative controls are not exposed in the public dashboard. */}
          <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 16, minHeight: 420 }}>
            <GraphVis apiBase={API} data={expandData} />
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
    </div>
  );
}
