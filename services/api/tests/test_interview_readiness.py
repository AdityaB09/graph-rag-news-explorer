"""Run only against a disposable test database; never use production credentials."""
import os
import unittest
from unittest.mock import patch

if os.getenv("GRAPH_RAG_TEST_DB") != "1":
    raise unittest.SkipTest("Use an isolated PostgreSQL test database")

from app import db, main, crawler
from app.schemas import ExpandRequest
from fastapi.testclient import TestClient
from pydantic import ValidationError

class InterviewReadiness(unittest.TestCase):
    def test_seed_scope_and_edge_integrity(self):
        from datetime import datetime, timezone
        a = db.upsert_document(url="https://example.test/a", title="Alpha", text="Alpha", published_at=datetime.now(timezone.utc))
        b = db.upsert_document(url="https://example.test/b", title="Beta", text="Beta", published_at=datetime.now(timezone.utc))
        with db.SessionLocal() as session:
            entity = db.upsert_entity(session, "TestAlpha", "ORG")
            db.link_doc_entity(session, doc_id=a, ent_id=entity, relation="MENTION")
            session.commit()
        nodes, edges = db.expand_graph(["ent:TESTALPHA"], 30)
        ids = {n["id"] for n in nodes}
        self.assertIn(f"doc:{a}", ids)
        self.assertNotIn(f"doc:{b}", ids)
        self.assertTrue(edges)
        self.assertTrue(all(e["source"] in ids and e["target"] in ids for e in edges))

    def test_related_graph_uses_shared_entities(self):
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        a = db.upsert_document(url="https://example.test/mesh-a", title="Mesh A", text="Evidence A", published_at=now)
        b = db.upsert_document(url="https://example.test/mesh-b", title="Mesh B", text="Evidence B", published_at=now)
        c = db.upsert_document(url="https://example.test/mesh-c", title="Unrelated", text="Unrelated", published_at=now)
        with db.SessionLocal() as session:
            ent = db.upsert_entity(session, "MeshSharedEntity", "ORG")
            for doc_id in [a,b]:
                db.link_doc_entity(session, doc_id=doc_id, ent_id=ent, relation="MENTION")
            session.commit()
        exact, _ = db.expand_graph([f"doc:{a}"], 30)
        self.assertNotIn(f"doc:{b}", {n["id"] for n in exact})
        nodes, edges = db.expand_graph([f"doc:{a}"], 30, include_related=True)
        ids = {n["id"] for n in nodes}
        self.assertIn(f"doc:{a}", ids)
        self.assertIn(f"doc:{b}", ids)
        self.assertNotIn(f"doc:{c}", ids)
        self.assertTrue(all(e["source"] in ids and e["target"] in ids for e in edges))
        self.assertEqual(next(n["snippet"] for n in nodes if n["id"] == f"doc:{a}"), "Evidence A")

    def test_concepts_are_text_grounded(self):
        from app.nlp import extract_concepts
        actual = dict(extract_concepts("The Hubble and James Webb space telescopes observe galaxies."))
        self.assertIn("James Webb", actual)
        self.assertIn("Space telescopes", actual)
        self.assertIn("Hubble", actual)
        self.assertNotIn("Climate change", actual)
        self.assertNotIn("Artificial intelligence", dict(extract_concepts("Rainfall in Spain")))

    def test_health_and_admin_route(self):
        client = TestClient(main.app)
        self.assertEqual(client.get("/health").status_code, 200)
        self.assertTrue(client.get("/health").json()["database_ready"])
        self.assertNotIn("/admin/flush", main.app.openapi()["paths"])

    def test_search(self):
        db.upsert_document(url="https://example.test/search", title="UniqueInterviewKeyword", text="search evidence")
        result = TestClient(main.app).get("/search", params={"q":"UniqueInterviewKeyword"})
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.json()["items"])

    def test_reject_unsafe_sources(self):
        for url in ["http://localhost", "https://127.0.0.1", "file:///tmp/data", "https://example.test"]:
            with self.subTest(url=url), self.assertRaises((ValueError, OSError)):
                crawler._validate_url(url)

    def test_invalid_window(self):
        with self.assertRaises(ValidationError):
            ExpandRequest(window_days=0)

    def test_bing_link_normalization(self):
        from urllib.parse import quote
        target = "http://science.nasa.gov/exoplanets/missions/"
        wrapped = "http://www.bing.com/news/apiclick.aspx?url=" + quote(target, safe="")
        self.assertEqual(crawler.normalize_feed_link(wrapped), "https://science.nasa.gov/exoplanets/missions/")
        for url in ("file:///etc/passwd", "https://user:pw@science.nasa.gov/"):
            with self.assertRaises(ValueError):
                crawler.normalize_feed_link(url)

    def test_curated_topic_does_not_depend_on_news_search(self):
        from uuid import uuid4
        sources = crawler.preset_sources("NASA exoplanets")
        self.assertEqual(len(sources), 5)
        self.assertTrue(all(u.startswith("https://science.nasa.gov/") for u in sources))
        self.assertEqual(crawler.preset_sources("unrelated custom topic"), [])
        with patch.object(main, "fetch_topic", side_effect=AssertionError("Should not use news search")), patch.object(main, "_ingest_single", side_effect=lambda url, **kwargs: {"doc_id": str(uuid4()), "url": url, "content_kind": "article"}):
            client = TestClient(main.app)
            response = client.post("/ingest/topic", json={"topic":"NASA exoplanets"})
            self.assertEqual(response.status_code, 200)
            job = client.get("/jobs/" + response.json()["job_id"]).json()
            self.assertEqual(job["status"], "done")
            self.assertEqual(job["result"]["count"], 5)

    def test_empty_ingestion(self):
        with patch.object(main, "fetch_url", return_value={"text":"","title":"Empty"}):
            with self.assertRaises(ValueError):
                main._ingest_single("https://www.nasa.gov/empty")

if __name__ == "__main__":
    unittest.main()
