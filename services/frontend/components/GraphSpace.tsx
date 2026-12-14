import React,{useEffect,useMemo,useRef,useState} from "react";
import GraphVis,{VisNode,VisEdge} from "./GraphVis";
type Graph={nodes:VisNode[];edges:VisEdge[]};
type Props={data:Graph;height?:number;onExplore?:(id:string)=>void};
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]||c));
function project(data:Graph,mode:string){
 const docs=data.nodes.filter(n=>n.type==="doc"),byId=new Map(data.nodes.map(n=>[n.id,n])),mentions=new Map<string,Set<string>>(),freq=new Map<string,number>();
 for(const e of data.edges){if(byId.get(e.source)?.type!=="doc"||byId.get(e.target)?.type!=="entity")continue;if(!mentions.has(e.source))mentions.set(e.source,new Set());mentions.get(e.source)!.add(e.target)}
 for(const ids of mentions.values())for(const id of ids)freq.set(id,(freq.get(id)||0)+1);
 const entities=data.nodes.filter(n=>n.type==="entity").sort((a,b)=>(freq.get(b.id)||0)-(freq.get(a.id)||0)||Number(b.entity_type==="CONCEPT")-Number(a.entity_type==="CONCEPT")||a.label.localeCompare(b.label));
 const nodes=[...(mode==="entities"?[]:docs),...entities.slice(0,mode==="mentions"?240:100)].map(n=>({...n,degree:freq.get(n.id)||0}));
 const keep=new Set(nodes.map(n=>n.id));
 const links=data.edges.filter(e=>keep.has(e.source)&&keep.has(e.target)).map(e=>({...e,weight:1}));
 if(mode!=="mentions"){
  const pairs=new Map<string,{source:string;target:string;label:string;weight:number}>();
  for(const ids of mentions.values()){const a=[...ids].filter(id=>keep.has(id)).sort();for(let i=0;i<a.length;i++)for(let j=i+1;j<a.length;j++){const key=JSON.stringify([a[i],a[j]]),old=pairs.get(key);pairs.set(key,{source:a[i],target:a[j],label:"Shared coverage",weight:(old?.weight||0)+1})}}
  links.push(...[...pairs.values()].filter(e=>e.weight>=2).sort((a,b)=>b.weight-a.weight).slice(0,120));
 }
 return {nodes,links};
}
function color(n:VisNode){return n.type==="doc"?"#60a5fa":n.entity_type==="CONCEPT"?"#c084fc":n.entity_type==="PERSON"?"#fbbf24":n.entity_type==="GPE"?"#34d399":"#2dd4bf"}
export default function GraphSpace({data,height=650,onExplore}:Props){
 const host=useRef<HTMLDivElement>(null),instance=useRef<any>(null),[mode,setMode]=useState("mesh"),[flat,setFlat]=useState(false),[failure,setFailure]=useState(""),[selected,setSelected]=useState<VisNode|null>(null),[spin,setSpin]=useState(false),[motion,setMotion]=useState(false);
 const projected=useMemo(()=>project(data,mode),[data,mode]);
 useEffect(()=>{setSelected(null)},[data,mode]);
 useEffect(()=>{
  if(flat||!host.current)return;let disposed=false;let observer:ResizeObserver|undefined;let g:any;const el=host.current;
  const contextLost=(event:Event)=>{event.preventDefault();setFailure("WebGL context lost; switched to 2D.");setFlat(true)};
  async function start(){
   try{
    const {default:ForceGraph3D}=await import("3d-force-graph");if(disposed)return;
    g=new (ForceGraph3D as any)(el,{controlType:"orbit",rendererConfig:{antialias:true,alpha:false}});
    instance.current=g;
    g.width(el.clientWidth).height(el.clientHeight).backgroundColor("#081221").showNavInfo(false)
     .nodeLabel((n:any)=>escape(n.label)).nodeColor(color).nodeVal((n:any)=>n.type==="doc"?5:2+Math.min(12,n.degree*1.4))
     .nodeResolution(12).nodeOpacity(.95).linkColor((l:any)=>l.weight>1?"#bd8aff":"#6080ab").linkOpacity(.55)
     .linkWidth((l:any)=>l.weight>1?Math.min(3,l.weight*.6):.6)
     .linkLabel((l:any)=>l.weight>1?l.weight+" shared documents":"Mention in source")
     .linkDirectionalParticles(0).cooldownTicks(110).onNodeClick((n:any)=>{setSelected(n);const x=n.x||0,y=n.y||0,z=n.z||0;const ratio=1+100/Math.max(1,Math.hypot(x,y,z));g.cameraPosition({x:x*ratio,y:y*ratio,z:z*ratio+25},{x,y,z},650)})
     .onBackgroundClick(()=>setSelected(null)).onEngineStop(()=>g.zoomToFit(450,45));
    g.d3Force("charge")?.strength(-115);
    g.d3Force("link")?.distance((l:any)=>l.weight>1?65:100);
    g.graphData({nodes:projected.nodes.map(n=>({...n})),links:projected.links.map(e=>({...e}))});
    const cameraControls=g.controls();if(cameraControls&&"autoRotate" in cameraControls){cameraControls.autoRotate=spin;cameraControls.autoRotateSpeed=.6}
    g.linkDirectionalParticles(motion?(l:any)=>l.weight>1?1:0:0);
    el.addEventListener("webglcontextlost",contextLost,true);
    observer=new ResizeObserver(()=>{if(!disposed&&g)g.width(el.clientWidth).height(el.clientHeight)});observer.observe(el);
   }catch(e){if(!disposed){setFailure("3D rendering unavailable; using the existing 2D view.");setFlat(true)}}
  }
  void start();
  return()=>{disposed=true;observer?.disconnect();el.removeEventListener("webglcontextlost",contextLost,true);if(g){try{g.pauseAnimation();g._destructor?.();g.renderer()?.dispose()}catch{} }instance.current=null;el.replaceChildren()};
 },[projected,flat]);
 useEffect(()=>{const g=instance.current;if(g){g.linkDirectionalParticles(motion?(l:any)=>l.weight>1?1:0:0);const c=g.controls();if(c&&"autoRotate" in c){c.autoRotate=spin;c.autoRotateSpeed=.6}}},[spin,motion,projected]);
 return <div>
  <div className="actions"><button className={!flat?"selected":""} onClick={()=>{setFlat(false);setFailure("")}}>3D universe</button><button className={flat?"selected":""} onClick={()=>setFlat(true)}>2D fallback</button>{!flat&&<>{["mesh","mentions","entities"].map(m=><button key={m} aria-pressed={mode===m} className={mode===m?"selected":""} onClick={()=>setMode(m)}>{m==="mesh"?"Connected mesh":m==="mentions"?"All mentions":"Entity network"}</button>)}<button onClick={()=>instance.current?.zoomToFit(600,45)}>Fit graph</button><button aria-pressed={spin} onClick={()=>setSpin(v=>!v)}>{spin?"Stop orbit":"Auto orbit"}</button><button aria-pressed={motion} onClick={()=>setMotion(v=>!v)}>{motion?"Stop particles":"Animate links"}</button><button onClick={()=>host.current?.requestFullscreen?.().catch(()=>{})}>Fullscreen</button></>}</div>
  {failure&&<p role="status" className="muted">{failure}</p>}
  {flat?<GraphVis data={data} height={height} onExplore={onExplore}/>:<><div ref={host} className="graph-canvas" data-testid="graph-3d" style={{height,width:"100%",background:"#081221",borderRadius:12,overflow:"hidden"}}/><p className="muted">Drag to orbit · right-drag to pan · scroll to zoom · select a sphere to inspect. Blue: document; purple: concept; teal: entity; amber: person; green: place. {projected.nodes.length} visible nodes · {projected.links.length} visible links. Purple links require at least two shared source documents.</p>{selected&&<div className="node-detail"><strong>{selected.label}</strong><p className="muted">{selected.type==="doc"?"Source document":selected.entity_type||"Entity"}</p>{selected.url&&/^https?:\/\//i.test(selected.url)&&<a href={selected.url} target="_blank" rel="noreferrer">Original source ↗</a>} <button onClick={()=>onExplore?.(selected.id)}>Expand neighborhood</button></div>}</>}
 </div>
}
