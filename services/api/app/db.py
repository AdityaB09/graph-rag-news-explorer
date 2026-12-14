# services/api/app/db.py
import os
import uuid
from datetime import datetime, timedelta
from typing import List, Tuple, Optional

from sqlalchemy import (
    create_engine, text as sa_text, func,
    Column, Integer, String, Text, DateTime, ForeignKey, select, desc, UniqueConstraint, insert, update
)
from sqlalchemy.orm import declarative_base, sessionmaker, relationship, Session
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

DATABASE_URL = os.environ["DATABASE_URL"]

engine = create_engine(DATABASE_URL, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
Base = declarative_base()


# ----------------------- Models -----------------------

class Document(Base):
    __tablename__ = "documents"
    id = Column(PG_UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    url = Column(Text, unique=True, nullable=False)
    title = Column(Text, nullable=True)
    source = Column(Text, nullable=True)
    published_at = Column(DateTime(timezone=True), nullable=True)
    text = Column(Text, nullable=True)

    entities = relationship("DocEntity", back_populates="document", cascade="all, delete-orphan")


class Entity(Base):
    __tablename__ = "entities"
    id = Column(Integer, primary_key=True)
    name = Column(Text, nullable=False)
    type = Column(String(50), nullable=True)

    __table_args__ = (UniqueConstraint("name", name="uq_entities_name"),)

    docs = relationship("DocEntity", back_populates="entity", cascade="all, delete-orphan")


class DocEntity(Base):
    __tablename__ = "doc_entities"
    id = Column(Integer, primary_key=True)
    doc_id = Column(PG_UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False)
    ent_id = Column(Integer, ForeignKey("entities.id", ondelete="CASCADE"), nullable=False)
    relation = Column(String(50), nullable=False)

    __table_args__ = (UniqueConstraint("doc_id", "ent_id", "relation", name="uq_doc_ent_rel"),)

    document = relationship("Document", back_populates="entities")
    entity = relationship("Entity", back_populates="docs")


# ------------------- Schema bootstrap -------------------

def init_schema() -> None:
    with engine.begin() as conn:
        Base.metadata.create_all(bind=conn)
        conn.execute(sa_text("""
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name='documents' AND column_name='source'
                ) THEN
                    ALTER TABLE documents ADD COLUMN source TEXT;
                END IF;

                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name='documents' AND column_name='text'
                ) THEN
                    ALTER TABLE documents ADD COLUMN text TEXT;
                END IF;
            END$$;
        """))


# ------------------ Upsert helpers ------------------

def upsert_document(
    *,
    url: str,
    title: Optional[str] = None,
    source: Optional[str] = None,
    published_at: Optional[datetime] = None,
    text: Optional[str] = None,
    text_content: Optional[str] = None,
) -> uuid.UUID:
    """
    Insert or update a document by URL. Returns the document UUID.
    Accepts both `text` and `text_content`; if both, `text` wins.
    """
    body_text = text if text is not None else text_content
    with SessionLocal() as s:
        doc = s.scalars(select(Document).where(Document.url == url)).first()
        if doc:
            if title is not None:
                doc.title = title
            if source is not None:
                doc.source = source
            if published_at is not None:
                doc.published_at = published_at
            if body_text is not None:
                doc.text = body_text
            s.commit()
            return doc.id

        new_id = uuid.uuid4()
        doc = Document(
            id=new_id,
            url=url,
            title=title,
            source=source,
            published_at=published_at,
            text=body_text,
        )
        s.add(doc)
        s.commit()
        return new_id


def upsert_entity(s: Session, name: str, etype: Optional[str] = None) -> int:
    """
    Ensure an entity row exists; return its integer id.
    Uses the caller's session (no commit here).
    """
    row = s.execute(select(Entity).where(Entity.name == name)).scalar_one_or_none()
    if row:
        if etype and getattr(row, "type", None) != etype:
            s.execute(update(Entity).where(Entity.id == row.id).values(type=etype))
            s.flush()
        return row.id

    ins = insert(Entity).values(name=name, type=etype).returning(Entity.id)
    new_id = s.execute(ins).scalar_one()
    s.flush()
    return new_id


def link_doc_entity(s: Session, *, doc_id: uuid.UUID, ent_id: int, relation: str) -> None:
    """
    Create a (doc, entity, relation) link using the SAME session/transaction.
    No commit here; caller decides when to commit.
    """
    rel = (relation or "").strip() or "mentions"
    exists = s.scalars(
        select(DocEntity).where(
            DocEntity.doc_id == doc_id,
            DocEntity.ent_id == ent_id,
            DocEntity.relation == rel,
        )
    ).first()
    if exists:
        return
    s.add(DocEntity(doc_id=doc_id, ent_id=ent_id, relation=rel))
    s.flush()


# ---------------- Graph query ----------------

def expand_graph(seed_ids: List[str], window_days: int = 30, include_related: bool = False) -> Tuple[list, list]:
    """Retrieve matching documents and only their linked entities."""
    from sqlalchemy import or_
    since = datetime.utcnow() - timedelta(days=window_days)
    with SessionLocal() as s:
        query = select(Document).where(or_(Document.published_at >= since, Document.published_at.is_(None)) if window_days == 3650 else Document.published_at >= since)
        if seed_ids:
            doc_ids, names = [], []
            for seed in seed_ids:
                if seed.startswith("doc:"):
                    try:
                        doc_ids.append(uuid.UUID(seed[4:]))
                    except ValueError:
                        continue
                elif seed.startswith("ent:"):
                    names.append(seed[4:].upper())
            linked = select(DocEntity.doc_id).join(Entity, Entity.id == DocEntity.ent_id).where(func.upper(Entity.name).in_(names))
            query = query.where(or_(Document.id.in_(doc_ids), Document.id.in_(linked)))
        docs = list(s.scalars(query.order_by(desc(Document.published_at).nulls_last()).limit(12 if include_related else 60)).all())
        # Extend a document/seed neighborhood by actual shared entity mentions.
        # Original documents are retained; unrelated articles are never appended.
        if include_related and docs and seed_ids:
            original_ids = [d.id for d in docs]
            shared_names = select(func.upper(Entity.name)).join(DocEntity, DocEntity.ent_id == Entity.id).where(DocEntity.doc_id.in_(original_ids)).distinct()
            overlap = func.count(func.distinct(func.upper(Entity.name)))
            related = select(Document.id, overlap.label("overlap")).join(DocEntity, DocEntity.doc_id == Document.id).join(Entity, Entity.id == DocEntity.ent_id).where(
                Document.id.not_in(original_ids), func.upper(Entity.name).in_(shared_names),
                or_(Document.published_at >= since, Document.published_at.is_(None)) if window_days == 3650 else Document.published_at >= since,
            ).group_by(Document.id).having(overlap >= 1).order_by(overlap.desc(), Document.id).limit(max(0, 12 - len(docs)))
            related_ids = [row[0] for row in s.execute(related)]
            if related_ids:
                found = {d.id: d for d in s.scalars(select(Document).where(Document.id.in_(related_ids)))}
                docs.extend(found[i] for i in related_ids if i in found)
        nodes = [{"id": f"doc:{d.id}", "label": d.title or d.url, "type": "doc", "url": d.url, "source": d.source, "snippet": (d.text or "")[:400], "published_at": d.published_at.isoformat() if d.published_at else None} for d in docs]
        pairs = s.execute(select(DocEntity.doc_id, Entity.name, Entity.type).join(Entity, Entity.id == DocEntity.ent_id).where(DocEntity.doc_id.in_([d.id for d in docs])).order_by(DocEntity.id).limit(600)).all()
        entities, edges, seen = {}, [], set()
        for doc_id, name, kind in pairs:
            key = f"ent:{name.upper()}"
            if key not in entities:
                entities[key] = {"id": key, "label": name, "type": "entity", "entity_type": kind, "mentions": 0}
            pair = (str(doc_id), key)
            if pair not in seen:
                seen.add(pair)
                entities[key]["mentions"] += 1
                edges.append({"source": f"doc:{doc_id}", "target": key, "label": "mentions"})
        return nodes + list(entities.values()), edges
