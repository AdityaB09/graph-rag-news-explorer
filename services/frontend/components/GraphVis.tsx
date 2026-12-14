import React,{useEffect,useRef,useState} from "react";
import * as d3 from "d3";
export type VisNode={id:string;label:string;type:"doc"|"entity";url?:string;source?:string;entity_type?:string};
export type VisEdge={source:string;target:string;label?:string;weight?:number};
type Node=VisNode & d3.SimulationNodeDatum;
type Edge=d3.SimulationLinkDatum<Node> & {label?:string;weight?:number};
type Props={apiBase?:string;data:{nodes:VisNode[];edges:VisEdge[]}|null;height?:number;onExplore?:(id:string)=>void};
function safeLink(url?:string){try{const u=new URL(url||"");return ["https:","http:"].includes(u.protocol)?u.href:undefined}catch{return undefined}}
export default function GraphVis({data,height=620,onExplore}:Props){
 const wrap=useRef<HTMLDivElement>(null),svgRef=useRef<SVGSVGElement>(null);
 const controls=useRef<{fit:()=>void;zoom:(n:number)=>void}|null>(null);
 const [width,setWidth]=useState(800),[selected,setSelected]=useState<VisNode|null>(null);
 const [labels,setLabels]=useState(false);
 const [mode,setMode]=useState<"mesh"|"mentions"|"entities">("mesh");
 useEffect(()=>{const el=wrap.current;if(!el)return;const ro=new ResizeObserver(()=>setWidth(Math.max(1,el.clientWidth)));ro.observe(el);return()=>ro.disconnect()},[]);
 useEffect(()=>{setSelected(null)},[data]);
 useEffect(()=>{
  if(!svgRef.current)return;
  const svg=d3.select(svgRef.current);svg.selectAll("*").remove();
  if(!data?.nodes.length)return;
  const byId=new Map(data.nodes.map(n=>[n.id,n]));
  const byDoc=new Map<string,Set<string>>();
  const mentionCount=new Map<string,number>();
  for(const e of data.edges){if(byId.get(e.source)?.type!=="doc"||byId.get(e.target)?.type!=="entity")continue;
   if(!byDoc.has(e.source))byDoc.set(e.source,new Set());byDoc.get(e.source)!.add(e.target);}
  for(const ents of byDoc.values())for(const id of ents)mentionCount.set(id,(mentionCount.get(id)||0)+1);
  const ranked=data.nodes.filter(n=>n.type==="entity").sort((a,b)=>(mentionCount.get(b.id)||0)-(mentionCount.get(a.id)||0)||a.label.localeCompare(b.label));
  const keep=new Set(ranked.slice(0,mode==="mentions"?ranked.length:36).map(n=>n.id));
  const nodes:Node[]=data.nodes.filter(n=>n.type==="doc"?mode!=="entities":keep.has(n.id)).map(n=>({...n}));
  const ids=new Set(nodes.map(n=>n.id));
  const edges:Edge[]=data.edges.filter(e=>ids.has(e.source)&&ids.has(e.target)).map(e=>({...e}));
  if(mode!=="mentions"){
   const pairs=new Map<string,{source:string;target:string;weight:number}>();
   for(const ents of byDoc.values()){
    const a=[...ents].filter(id=>keep.has(id)).sort();
    for(let i=0;i<a.length;i++)for(let j=i+1;j<a.length;j++){const key=JSON.stringify([a[i],a[j]]);const old=pairs.get(key);pairs.set(key,{source:a[i],target:a[j],weight:(old?.weight||0)+1})}
   }
   // Never invent a relationship. Only repeated co-mentions across distinct documents.
   const co=[...pairs.values()].filter(e=>e.weight>=2).sort((a,b)=>b.weight-a.weight).slice(0,48);
   edges.push(...co.map(e=>({...e,label:"co-mentioned"})));
  }
  const degree=new Map<string,number>();for(const e of data.edges){degree.set(e.source,(degree.get(e.source)||0)+1);degree.set(e.target,(degree.get(e.target)||0)+1)}
  const root=svg.append("g");
  const zoom=d3.zoom<SVGSVGElement,unknown>().scaleExtent([0.05,5]).on("zoom",e=>root.attr("transform",e.transform.toString()));
  svg.call(zoom);
  const sim=d3.forceSimulation<Node>(nodes)
   .force("link",d3.forceLink<Node,Edge>(edges).id(n=>n.id).distance(e=>e.label==="co-mentioned"?90:125).strength(e=>e.label==="co-mentioned"?.22:.4))
   .force("charge",d3.forceManyBody().strength(-120))
   .force("center",d3.forceCenter(width/2,height/2))
   .force("collision",d3.forceCollide<Node>().radius(n=>n.type==="doc"?24:18)).stop();
  sim.tick(180);
  const lines=root.append("g").selectAll("line").data(edges).join("line").attr("stroke",e=>e.label==="co-mentioned"?"#c084fc":"#91a5c3").attr("stroke-width",e=>e.weight?Math.min(4,1+e.weight*.6):1.2).attr("stroke-dasharray",e=>e.label==="co-mentioned"?"5 3":null).attr("stroke-opacity",.7);
  lines.append("title").text(e=>e.weight?e.weight+" shared documents":"Document mentions entity");
  const circles=root.append("g").selectAll("circle").data(nodes).join("circle")
   .attr("r",n=>n.type==="doc"?10:Math.min(15,7+Math.sqrt(degree.get(n.id)||0)))
   .attr("fill",n=>n.type==="doc"?"#60a5fa":n.entity_type==="PERSON"?"#fbbf24":n.entity_type==="GPE"?"#34d399":"#2dd4bf").attr("stroke","#14243c").attr("stroke-width",1.8)
   .attr("tabindex",0).attr("role","button").attr("aria-label",n=>n.label).style("cursor","pointer");
  circles.append("title").text(n=>n.label);
  const label=root.append("g").selectAll("text").data(nodes).join("text").attr("font-size",12).attr("fill","#e5eefb")
   .attr("stroke","#14243c").attr("stroke-width",3).attr("paint-order","stroke").attr("pointer-events","none")
   .attr("display",n=>labels||nodes.length<30||n.type==="doc"||n.type==="entity"&&(degree.get(n.id)||0)>=3?null:"none")
   .text(n=>n.label.length>38?n.label.slice(0,35)+"…":n.label);
  function draw(){lines.attr("x1",e=>(e.source as Node).x||0).attr("y1",e=>(e.source as Node).y||0).attr("x2",e=>(e.target as Node).x||0).attr("y2",e=>(e.target as Node).y||0);circles.attr("cx",n=>n.x||0).attr("cy",n=>n.y||0);label.attr("x",n=>(n.x||0)+12).attr("y",n=>(n.y||0)+4)}
  function fit(){const bounds=root.node()?.getBBox();if(!bounds||!bounds.width||!bounds.height)return;const scale=Math.min(2.4,(width-64)/bounds.width,(height-64)/bounds.height);svg.call(zoom.transform,d3.zoomIdentity.translate(width/2,height/2).scale(Math.max(.05,scale)).translate(-bounds.x-bounds.width/2,-bounds.y-bounds.height/2))}
  function focus(n:Node){setSelected(n);const connected=new Set([n.id]);for(const e of edges){const a=(e.source as Node).id,b=(e.target as Node).id;if(a===n.id)connected.add(b);if(b===n.id)connected.add(a)}circles.attr("opacity",v=>connected.has(v.id)?1:.18);lines.attr("stroke-opacity",e=>(e.source as Node).id===n.id||(e.target as Node).id===n.id?1:.1);label.attr("display",v=>connected.has(v.id)?null:"none").attr("opacity",1)}
  circles.on("click",(_,n)=>focus(n)).on("keydown",(e,n)=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();focus(n)}})
   .call(d3.drag<SVGCircleElement,Node>().on("start",(_,n)=>{n.fx=n.x;n.fy=n.y;sim.alphaTarget(.2).restart()}).on("drag",(e,n)=>{n.fx=e.x;n.fy=e.y}).on("end",(_,n)=>{n.fx=null;n.fy=null;sim.alphaTarget(0)}));
  svg.on("dblclick.zoom",null).on("click.clear",e=>{if(e.target===svgRef.current){setSelected(null);circles.attr("opacity",1);lines.attr("stroke-opacity",.6);label.attr("display",n=>labels||nodes.length<30||n.type==="entity"&&(degree.get(n.id)||0)>=3?null:"none")}});
  sim.on("tick",draw);draw();fit();
  controls.current={fit,zoom:n=>svg.call(zoom.scaleBy,n)};
  return()=>{sim.stop();svg.on(".zoom",null).on(".clear",null);controls.current=null};
 },[data,width,height,labels,mode]);
 return <div>
  <div className="actions" aria-label="Graph controls">{(["mesh","mentions","entities"] as const).map(m=><button key={m} className={mode===m?"selected":""} aria-pressed={mode===m} onClick={()=>{setSelected(null);setMode(m)}}>{m==="mesh"?"Connected mesh":m==="mentions"?"All mentions":"Entity network"}</button>)}<button onClick={()=>controls.current?.zoom(1.3)} aria-label="Zoom in">＋</button><button onClick={()=>controls.current?.zoom(1/1.3)} aria-label="Zoom out">−</button><button onClick={()=>controls.current?.fit()}>Fit graph</button><button aria-pressed={labels} onClick={()=>setLabels(v=>!v)}>{labels?"Fewer labels":"Show all labels"}</button><button onClick={()=>{if(wrap.current?.requestFullscreen)void wrap.current.requestFullscreen().catch(()=>{})}}>Fullscreen</button><span className="muted">{data?.nodes.length||0} retrieved nodes · {data?.edges.length||0} source links</span></div>
  <div ref={wrap} className="graph-canvas" style={{width:"100%",height,overflow:"hidden",borderRadius:12,border:"1px solid #d9e2ed",background:"radial-gradient(#263c58 1px, #101e32 1px)",backgroundSize:"20px 20px"}}><svg ref={svgRef} width="100%" height="100%" aria-label="Interactive document entity graph" style={{display:"block",touchAction:"none"}}/></div>
  {selected?<div className="node-detail"><b>{selected.label}</b><p className="muted">{selected.type==="doc"?"Document":selected.entity_type||"Entity"} · {data?.edges.filter(e=>e.source===selected.id||e.target===selected.id).length||0} mention links in this graph</p>{safeLink(selected.url)&&<a href={safeLink(selected.url)} target="_blank" rel="noreferrer">Open original source ↗</a>} {onExplore&&<button onClick={()=>onExplore(selected.id)}>Explore this neighborhood</button>}</div>:<p className="muted">Blue: articles · teal: organizations/other · amber: people · green: places · dashed purple: repeated co-mentions. Mesh limits entities to 36 for readability; All mentions shows the original graph.</p>}
 </div>
}
