# services/api/app/schemas.py
from __future__ import annotations
from pydantic import BaseModel, Field
from typing import List, Dict, Any

class Health(BaseModel):
    status: str = "ok"
    database_ready: bool = False
    search_enabled: bool = False

class IngestTopicRequest(BaseModel):
    topic: str = Field(min_length=2, max_length=120)

class IngestRssRequest(BaseModel):
    rss_url: str = Field(min_length=8, max_length=2048)

class IngestUrlRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)

class JobCreateResponse(BaseModel):
    job_id: str

class JobStatusResponse(BaseModel):
    job_id: str
    status: str
    result: Dict[str, Any] | None = None

class GraphNode(BaseModel):
    id: str
    label: str
    type: str
    url: str | None = None
    source: str | None = None
    published_at: str | None = None
    entity_type: str | None = None
    mentions: int | None = None
    snippet: str | None = None

class GraphEdge(BaseModel):
    source: str
    target: str
    label: str

class ExpandRequest(BaseModel):
    seed_ids: List[str] = Field(default_factory=list, max_length=20)
    max_hops: int = 2
    include_related: bool = False
    window_days: int = Field(14, ge=1, le=3650)

class ExpandResponse(BaseModel):
    nodes: List[GraphNode]
    edges: List[GraphEdge]
