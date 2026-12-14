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

    def test_analyst_locked_and_no_paid_fallback(self):
        from app import analyst
        from unittest.mock import patch
        from uuid import uuid4
        env = {"ANALYST_ACCESS_CODE":"test-only-code", "ANALYST_SESSION_KEY":"a"*64, "SLM_ENABLED":"0"}
        with patch.dict(os.environ,env), patch.object(analyst,"reserve") as reserve:
            client = TestClient(main.app, base_url="https://graph-rag-news-explorer.vercel.app")
            origin = {"Origin":analyst.ORIGIN}
            body = {"question":"What is this?", "seed_ids":["doc:"+str(uuid4())]}
            self.assertEqual(client.post("/analyst/ask",json=body,headers=origin).status_code,401)
            self.assertEqual(client.post("/analyst/unlock",json={"code":"wrong"},headers=origin).status_code,401)
            self.assertEqual(client.post("/analyst/unlock",json={"code":"test-only-code"}).status_code,403)
            result = client.post("/analyst/unlock",json={"code":"test-only-code"},headers=origin)
            self.assertEqual(result.status_code,200)
            self.assertIn("HttpOnly",result.headers["set-cookie"])
            self.assertFalse(result.json()["hosted_available"])
            with patch.object(analyst.requests,"post",side_effect=AssertionError("No paid fallback")):
                self.assertEqual(client.post("/analyst/ask",json=body,headers=origin).status_code,503)
            self.assertTrue(client.get("/analyst/status").json()["unlocked"])
            client.post("/analyst/lock",headers=origin)
            self.assertFalse(client.get("/analyst/status").json()["unlocked"])

    def test_analyst_atomic_limit(self):
        from app import analyst
        from uuid import uuid4
        import time
        from fastapi import HTTPException
        key="test:"+str(uuid4())
        analyst.reserve([(key,1,int(time.time())+60)])
        with self.assertRaises(HTTPException) as err:
            analyst.reserve([(key,1,int(time.time())+60)])
        self.assertEqual(err.exception.status_code,429)

    def test_email_otp_limits_and_single_use(self):
        from app import analyst, analyst_otp
        from sqlalchemy import text
        from fastapi import HTTPException
        env = {"ANALYST_ACCESS_CODE":"test-request-pin", "ANALYST_SESSION_KEY":"a"*64, "SLM_ENABLED":"0"}
        with db.engine.begin() as conn:
            analyst_otp._tables(conn)
            conn.execute(text("DELETE FROM analyst_otp"))
            conn.execute(text("DELETE FROM analyst_otp_mail"))
        with patch.dict(os.environ,env), patch.object(analyst_otp,"ready",return_value=True), patch.object(analyst,"reserve"), patch.object(analyst_otp,"deliver") as deliver:
            client=TestClient(main.app,base_url=analyst.ORIGIN)
            headers={"Origin":analyst.ORIGIN}
            self.assertEqual(client.post("/analyst/request-code",json={"code":"bad"},headers=headers).status_code,401)
            self.assertEqual(client.post("/analyst/request-code",json={"code":"test-request-pin"}).status_code,403)
            deliver.assert_not_called()
            result=client.post("/analyst/request-code",json={"code":"test-request-pin"},headers=headers)
            self.assertEqual(result.status_code,200)
            challenge=result.json()["challenge"]
            code=deliver.call_args.args[0]
            self.assertRegex(code,r"^[0-9]{8}$")
            self.assertNotIn(code,result.text)
            self.assertEqual(client.post("/analyst/request-code",json={"code":"test-request-pin"},headers=headers).status_code,429)
            deliver.assert_called_once()
            self.assertEqual(client.post("/analyst/unlock",json={"code":"test-request-pin"},headers=headers).status_code,401)
            self.assertEqual(client.post("/analyst/unlock",json={"code":code,"challenge":challenge},headers=headers).status_code,200)
            self.assertEqual(client.post("/analyst/unlock",json={"code":code,"challenge":challenge},headers=headers).status_code,401)
            with db.engine.begin() as conn:
                conn.execute(text("UPDATE analyst_otp_mail SET sent_at=sent_at-121"))
            result=client.post("/analyst/request-code",json={"code":"test-request-pin"},headers=headers)
            challenge=result.json()["challenge"]
            code=deliver.call_args.args[0]
            wrong="00000000" if code!="00000000" else "11111111"
            for _ in range(5):
                self.assertFalse(analyst_otp.consume(challenge,wrong,analyst.sign))
            self.assertFalse(analyst_otp.consume(challenge,code,analyst.sign))
            with db.engine.begin() as conn:
                conn.execute(text("UPDATE analyst_otp_mail SET sent_at=sent_at-121"))
            analyst_otp.create_challenge(analyst.sign)
            with db.engine.begin() as conn:
                conn.execute(text("UPDATE analyst_otp_mail SET sent_at=sent_at-121"))
            with self.assertRaises(HTTPException) as err:
                analyst_otp.create_challenge(analyst.sign)
            self.assertEqual(err.exception.status_code,429)
            self.assertEqual(deliver.call_count,3)

    def test_empty_ingestion(self):
        with patch.object(main, "fetch_url", return_value={"text":"","title":"Empty"}):
            with self.assertRaises(ValueError):
                main._ingest_single("https://www.nasa.gov/empty")

if __name__ == "__main__":
    unittest.main()
