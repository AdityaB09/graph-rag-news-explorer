# services/api/app/main.py
from __future__ import annotations

import os
import json
import time
from uuid import uuid4
from datetime import datetime
from email.utils import parsedate_to_datetime
from threading import BoundedSemaphore
from urllib.parse import urlsplit
from typing import Dict, Any, List, Optional

from fastapi import FastAPI, BackgroundTasks, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from sqlalchemy import text as sa_text, func, select, desc

from .schemas import (
    Health, IngestTopicRequest, IngestRssRequest, IngestUrlRequest,
    JobCreateResponse, JobStatusResponse,
    ExpandRequest, ExpandResponse, GraphNode, GraphEdge
)
from .db import (
    init_schema, SessionLocal, upsert_document, upsert_entity,
    link_doc_entity, expand_graph, engine, Document, Entity, DocEntity
)
from .crawler import fetch_url, fetch_rss, fetch_topic, _validate_url, preset_sources, normalize_feed_link
from .nlp import extract_entities, extract_concepts, embed
from .search import index_document, ensure_index

# --------------------------------------------------------------------------------------
# Feature flags to keep Render instance stable (avoid OOM from local embeddings)
# --------------------------------------------------------------------------------------
EMBED_DISABLED = (os.getenv("EMBED_DISABLED", "").lower() in ("1", "true", "yes"))
INDEX_DISABLED = (os.getenv("INDEX_DISABLED", "").lower() in ("1", "true", "yes"))

# --------------------------------------------------------------------------------------
# Job store (Redis-backed with in-memory fallback) so /jobs/{id} survives restarts
# --------------------------------------------------------------------------------------
REDIS_URL = os.getenv("REDIS_URL") or os.getenv("UPSTASH_REDIS_REST_URL")
_redis = None
_redis_mode = "memory"
if REDIS_URL:
    try:
        import redis  # ensure 'redis' is in requirements
        # Upstash "rediss://" needs SSL=True; plain "redis://" doesn't.
        use_ssl = REDIS_URL.startswith("rediss://")
        _redis = redis.from_url(REDIS_URL, decode_responses=True, socket_connect_timeout=3, socket_timeout=3)
        _redis.ping()
        _redis_mode = "redis"
        print("[jobs] Redis connected")
    except Exception as _e:
        print("[jobs] Redis unavailable; falling back to memory.")
        _redis = None
        _redis_mode = "memory"

_memory_jobs: Dict[str, Dict[str, Any]] = {}

def _job_key(job_id: str) -> str:
    return f"jobs:{job_id}"

def _jobs_set(job_id: str, status: str, result: Optional[dict] = None, ttl_s: int = 24 * 3600) -> None:
    doc = {"status": status, "result": result or {}, "ts": time.time()}
    now = time.time()
    for key in list(_memory_jobs):
        if now - _memory_jobs[key]["ts"] > ttl_s:
            _memory_jobs.pop(key, None)
    if len(_memory_jobs) >= 2000:
        _memory_jobs.pop(next(iter(_memory_jobs)), None)
    if _redis:
        try:
            _redis.setex(_job_key(job_id), ttl_s, json.dumps(doc))
        except Exception as e:
            print("[jobs] Redis write failed; using memory")
            _memory_jobs[job_id] = doc
    else:
        _memory_jobs[job_id] = doc

def _jobs_get(job_id: str) -> Optional[dict]:
    if _redis:
        try:
            raw = _redis.get(_job_key(job_id))
            return json.loads(raw) if raw else _memory_jobs.get(job_id)
        except Exception as e:
            print("[jobs] Redis read failed; using memory")
            return _memory_jobs.get(job_id)
    return _memory_jobs.get(job_id)

_ingestion_slots = BoundedSemaphore(1)

def _run_ingestion(work):
    try:
        work()
    finally:
        _ingestion_slots.release()


# --------------------------------------------------------------------------------------
# FastAPI app + CORS
# --------------------------------------------------------------------------------------
app = FastAPI(title="Graph-RAG News Explorer (real)")
from .analyst import router as analyst_router
app.include_router(analyst_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_credentials=False, allow_methods=["*"], allow_headers=["*"],
)

# init DB + index
init_schema()
try:
    ensure_index()  # returns False when disabled; that's OK
except Exception as e:
    print(f"[main] ensure_index skipped/failed: {e}")


@app.get("/health", response_model=Health)
def health():
    try:
        with engine.connect() as conn:
            conn.execute(sa_text("SELECT 1"))
    except Exception:
        raise HTTPException(503, "Database unavailable")
    return Health(database_ready=True, search_enabled=False)


# --------------------------------------------------------------------------------------
# Core ingest worker
# --------------------------------------------------------------------------------------
def _ingest_single(url: str, title_hint: str | None = None, source: str = "", summary: str = "", published: str = "") -> dict:
    if title_hint:
        url = normalize_feed_link(url)
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Invalid article source URL")
    page = fetch_url(url)
    title = title_hint or page.get("title") or url
    text = page.get("text") or ""
    content_kind = "article"
    if len(text.strip()) < 100 and title_hint:
        from bs4 import BeautifulSoup
        excerpt = BeautifulSoup(summary or "", "html.parser").get_text(" ", strip=True)
        if len(excerpt) >= 30 and excerpt.casefold() != title_hint.casefold():
            text, content_kind = excerpt, "feed excerpt"
        else:
            text, content_kind = "", "feed headline only"
    elif len(text.strip()) < 100:
        raise ValueError("Article content unavailable or too short")
    # A feed-only retry must not overwrite previously downloaded article text.
    if content_kind != "article":
        with SessionLocal() as session:
            existing = session.scalars(select(Document).where(Document.url == url)).first()
            if existing and existing.text and len(existing.text.strip()) >= 100:
                text = existing.text
                content_kind = "article" if (existing.source or "").endswith(" | article") else "stored content"
    source = source + " | " + content_kind
    published_at = page.get("published_at")
    if not published_at and published:
        try:
            published_at = parsedate_to_datetime(published)
        except (ValueError, TypeError):
            pass

    # 1) persist/ensure doc
    doc_id = upsert_document(url=url, title=title, source=source, text=text, published_at=published_at)

    # 2) NER (best-effort)
    try:
        try:
            ents = extract_entities(text, title=title)
        except TypeError:
            ents = extract_entities(text)
    except Exception as nlp_err:
        print(f"[ingest] extract_entities error: {nlp_err}")
        ents = []

    # Concept matches are independently grounded in source text.
    concepts = extract_concepts(text, title)
    names = {name.casefold() for name, _ in concepts}
    ents = concepts + [(name, kind) for name, kind in ents if name.casefold() not in names]

    # 3) Upsert entities + links
    ent_names: list[str] = []
    with SessionLocal() as s:
        for name, etype in ents:
            ent_id = upsert_entity(s, name, etype)
            link_doc_entity(s, doc_id=doc_id, ent_id=ent_id, relation="MENTION")
            ent_names.append(name)
        s.commit()

    # 4) Embed + index are OPTIONAL and NON-FATAL
    vec = None
    if not EMBED_DISABLED:
        try:
            vec = embed((title or "") + "\n" + text[:4000])
        except Exception as e:
            print(f"[ingest] embed skipped (error): {e}")

    if not INDEX_DISABLED:
        try:
            index_document(doc_id, title, url, source, published_at, entities=ent_names, embedding=vec)
        except Exception as _e:
            print(f"[ingest] index_document warning: {_e}")

    print(f"[ingest] OK -> doc_id={doc_id} title={title!r}")
    return {
        "doc_id": str(doc_id),
        "title": title,
        "url": url,
        "content_kind": content_kind,
        "entities": ent_names,
        "published_at": published_at.isoformat() if published_at else None,
    }


# --------------------------------------------------------------------------------------
# Topic ingestion
# --------------------------------------------------------------------------------------
@app.post("/ingest/topic", response_model=JobCreateResponse)
def ingest_topic(req: IngestTopicRequest, background_tasks: BackgroundTasks):
    job_id = str(uuid4())
    _jobs_set(job_id, "queued")

    def work():
        try:
            _jobs_set(job_id, "running")
            results = []
            # For curated presets, fetch authoritative primary sources directly.
            # External search throttling should not make the demo unusable.
            primary = preset_sources(req.topic)
            for url in primary[:5]:
                try:
                    results.append(_ingest_single(url, source="curated primary source"))
                    _jobs_set(job_id, "running", {"ingested_so_far": len(results)})
                except Exception as ie:
                    print(f"[ingest] primary source unavailable: {ie}")
            t = {"source_used": "curated primary sources", "attempts": [], "items": []} if results else fetch_topic(req.topic)
            items = t.get("items") or []
            for i, item in enumerate(items[:5], start=1):
                try:
                    res = _ingest_single(item["url"], item.get("title"), source=f"topic:{t.get('source_used') or 'unknown'}", summary=item.get('summary', ''), published=item.get('published', ''))
                    results.append(res)
                    _jobs_set(job_id, "running", {"ingested_so_far": len(results)})
                except Exception as ie:
                    print(f"[ingest] item error: {ie}")
            _jobs_set(job_id, "done" if results else "error", {
                "count": len(results),
                "error": None if results else "No feed items could be saved; try an approved RSS feed",
                "source_used": t.get("source_used"),
                "attempts": t.get("attempts", []),
                "ingested": results,
            })
        except Exception as e:
            _jobs_set(job_id, "error", {"error": "Ingestion failed; check source availability"})

    if not _ingestion_slots.acquire(blocking=False):
        _jobs_set(job_id, "error", {"error": "Ingestion busy"})
        raise HTTPException(429, "Ingestion busy; retry later")
    background_tasks.add_task(_run_ingestion, work)
    return JobCreateResponse(job_id=job_id)


# --------------------------------------------------------------------------------------
# RSS ingestion
# --------------------------------------------------------------------------------------
@app.post("/ingest/rss", response_model=JobCreateResponse)
def ingest_rss(req: IngestRssRequest, background_tasks: BackgroundTasks):
    try:
        _validate_url(req.rss_url)
    except (ValueError, OSError):
        raise HTTPException(400, "Unsupported news feed URL")
    job_id = str(uuid4())
    _jobs_set(job_id, "queued")

    def work():
        try:
            _jobs_set(job_id, "running")
            items, diag = fetch_rss(req.rss_url)
            results: List[Dict[str, Any]] = []
            for i, item in enumerate(items[:5], start=1):
                try:
                    res = _ingest_single(item["url"], item.get("title"), source=req.rss_url, summary=item.get("summary", ""), published=item.get("published", ""))
                    results.append(res)
                    _jobs_set(job_id, "running", {"ingested_so_far": len(results)})
                except Exception as ie:
                    print(f"[ingest] item error: {ie}")
            _jobs_set(job_id, "done" if results else "error", {
                "error": None if results else "No usable articles retrieved",
                "count": len(results),
                "diag": diag,
                "ingested": results
            })
        except Exception as e:
            _jobs_set(job_id, "error", {"error": "Ingestion failed; check source availability"})

    if not _ingestion_slots.acquire(blocking=False):
        _jobs_set(job_id, "error", {"error": "Ingestion busy"})
        raise HTTPException(429, "Ingestion busy; retry later")
    background_tasks.add_task(_run_ingestion, work)
    return JobCreateResponse(job_id=job_id)


# --------------------------------------------------------------------------------------
# Single URL ingestion
# --------------------------------------------------------------------------------------
@app.post("/ingest/url", response_model=JobCreateResponse)
def ingest_url(req: IngestUrlRequest, background_tasks: BackgroundTasks):
    try:
        _validate_url(req.url)
    except (ValueError, OSError):
        raise HTTPException(400, "Unsupported article URL")
    job_id = str(uuid4())
    _jobs_set(job_id, "queued")

    def work():
        try:
            _jobs_set(job_id, "running")
            result = _ingest_single(req.url, source="single-url")
            _jobs_set(job_id, "done", {"ingested": [result]})
        except Exception as e:
            _jobs_set(job_id, "error", {"error": "Ingestion failed; check source availability"})

    if not _ingestion_slots.acquire(blocking=False):
        _jobs_set(job_id, "error", {"error": "Ingestion busy"})
        raise HTTPException(429, "Ingestion busy; retry later")
    background_tasks.add_task(_run_ingestion, work)
    return JobCreateResponse(job_id=job_id)


# --------------------------------------------------------------------------------------
# Jobs & Graph
# --------------------------------------------------------------------------------------
@app.get("/jobs/{job_id}", response_model=JobStatusResponse)
def jobs(job_id: str):
    j = _jobs_get(job_id)
    if not j:
        raise HTTPException(404, "job not found")
    return JobStatusResponse(job_id=job_id, status=j["status"], result=j.get("result"))


@app.post("/graph/expand", response_model=ExpandResponse)
def graph_expand(req: ExpandRequest):
    nodes, edges = expand_graph(req.seed_ids, req.window_days, include_related=req.include_related)
    return ExpandResponse(
        nodes=[GraphNode(**n) for n in nodes],
        edges=[GraphEdge(**e) for e in edges],
    )


# --------------------------------------------------------------------------------------
# Admin: Flush, Stats, Entities, Recent, Checks
# --------------------------------------------------------------------------------------

@app.get("/admin/stats")
def admin_stats():
    with SessionLocal() as s:
        docs = s.scalar(select(func.count(Document.id))) or 0
        ents = s.scalar(select(func.count(Entity.id))) or 0
        links = s.scalar(select(func.count(DocEntity.id))) or 0
    return {"status": "ok", "documents": int(docs), "entities": int(ents), "doc_entities": int(links)}


@app.get("/admin/entities")
def admin_entities(limit: int = Query(50, ge=1, le=100)):
    with SessionLocal() as s:
        q = (
            s.query(Entity.name, func.count(DocEntity.id))
            .join(DocEntity, DocEntity.ent_id == Entity.id)
            .group_by(Entity.name)
            .order_by(func.count(DocEntity.id).desc())
            .limit(limit)
        )
        rows = q.all()

    out = []
    for name, cnt in rows:
        out.append({
            "id": f"ent:{name.upper()}",
            "label": name,
            "links": int(cnt),
        })
    return {"status": "ok", "entities": out}


@app.get("/admin/recent_docs")
def recent_docs(limit: int = Query(50, ge=1, le=500)):
    with SessionLocal() as s:
        rows = (
            s.query(Document.id, Document.title, Document.url, Document.source, Document.published_at)
             .order_by(desc(Document.published_at).nulls_last())
             .limit(limit)
             .all()
        )
    return {"status": "ok", "items": [
        {"id": str(r.id), "title": r.title, "url": r.url, "source": r.source,
         "published_at": (r.published_at.isoformat() if r.published_at else None)}
        for r in rows
    ]}


@app.get("/admin/checks")
def admin_checks():
    """
    Lightweight self-checks to debug deployment quickly.
    """
    # Redis ping status
    redis_ok = False
    if _redis:
        try:
            _redis.ping()
            redis_ok = True
        except Exception:
            redis_ok = False

    return {
        "status": "ok",
        "embed_disabled": EMBED_DISABLED,
        "index_disabled": INDEX_DISABLED,
        "job_store": _redis_mode,
        "redis_url_present": bool(REDIS_URL),
        "redis_ok": redis_ok,
        "time_utc": datetime.utcnow().isoformat() + "Z",
    }

@app.get("/search")
def search_documents(q: str = Query(..., min_length=2, max_length=120), limit: int = Query(20, ge=1, le=50)):
    from sqlalchemy import or_
    if len(q.strip()) < 2:
        raise HTTPException(422, "Enter at least two non-space characters")
    pattern = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    with SessionLocal() as s:
        rows = s.scalars(select(Document).where(or_(Document.title.ilike(pattern), Document.text.ilike(pattern))).order_by(desc(Document.published_at)).limit(limit)).all()
        return {"mode": "database_keyword", "items": [{"id": str(d.id), "title": d.title, "url": d.url, "source": d.source, "published_at": d.published_at.isoformat() if d.published_at else None, "snippet": (d.text or "")[:320]} for d in rows]}
