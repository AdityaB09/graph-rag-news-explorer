const backend=(process.env.NEXT_PUBLIC_API_BASE || process.env.NEXT_PUBLIC_API_URL || "https://graph-rag-news-explorer.onrender.com").replace(/\/+$/, "");
const routes=["analyst/status","analyst/request-code","analyst/unlock","analyst/lock","analyst/ask","health","search","admin/entities","admin/stats","graph/expand","ingest/topic","ingest/rss","ingest/url","jobs/:id","admin/recent_docs","admin/entities","admin/stats","search"];
export default {
 reactStrictMode:true,
 async rewrites(){return routes.map(path=>({source:"/engine/"+path,destination:backend+"/"+path}));}
};
