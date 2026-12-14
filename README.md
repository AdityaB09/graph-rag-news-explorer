# Graph-RAG News Explorer

A news retrieval and document-entity graph exploration workspace. The graph provides deterministic evidence analytics and an optional local LLM explanation.

## Architecture

```mermaid
flowchart LR
  UI[Next.js / Three.js / D3] --> API[FastAPI]
  API --> DB[(PostgreSQL)]
  API --> JOB[Bounded ingestion jobs]
  JOB --> RSS[Approved public news sources]
  JOB --> NLP[spaCy or heuristic NER]
  NLP --> DB
  JOB --> REDIS[(Redis optional)]
  JOB --> OS[(OpenSearch optional indexing)]
```

## Demo

1. Connect the backend (Render Free may need a cold start).
2. Search stored news by title or text. This is PostgreSQL keyword retrieval, not semantic search.
3. Choose a matching article or entity and expand its linked graph.
4. Toggle related articles, explore the interactive 3D connected mesh, original mention graph or entity network (with 2D fallback), and inspect the ranked next investigations. The mesh draws repeated co-mentions only when supported by at least two retrieved documents.
5. Optionally enable the Local AI analyst, which downloads the SmolLM2-360M-Instruct ONNX q4 model and runs inference locally in a browser worker. It receives bounded graph evidence and excerpts; the output may be wrong and must be checked against the sources. No API key or server-side model billing is required. Initial model weights are approximately 386 MB; CPU inference may be slow. Disable AI to terminate the worker.
6. Try topic, approved HTTPS article or RSS ingestion. For a richer graph, use the NASA Telescope research network pack: five overlapping official pages are submitted as sequential URL jobs. Multiple successful jobs accumulate in the same workspace and deduplicate by document ID. Individual failures are reported without deleting saved documents. Graph requests are bounded to 60 session seeds. The connected 3D projection shows at most 100 entities; All mentions supports up to 240 entities. Extracted concepts are supported by explicit matches in article titles or text.

## Configuration

Backend: set DATABASE_URL (required), REDIS_URL (optional), EMBED_DISABLED=1 and INDEX_DISABLED=1 for low-memory hosting. NEWS_ALLOWED_HOSTS can extend the trusted source list. Never commit credentials. Rotate any previously exposed database credentials with the provider.

Frontend: set NEXT_PUBLIC_API_BASE to the backend origin. The same-origin /engine proxy forwards API requests.

Local backend: install services/api/requirements.txt in a virtual environment; from services/api run `uvicorn app.main:app --port 8080`. Use a separate development PostgreSQL database. Frontend: from services/frontend run `npm install` then `npm run dev` (set NEXT_PUBLIC_API_BASE=http://localhost:8080).

## API

GET /health, GET /search?q=..., GET /admin/recent_docs, GET /admin/entities, POST /graph/expand, POST /ingest/topic, POST /ingest/rss, POST /ingest/url, GET /jobs/{id}. The public destructive flush route is removed. Graph edges represent document mentions, not verified causal relations. POST /graph/expand accepts include_related=true to add up to 24 documents when expanding smaller seed sets, retaining up to 60 explicit documents ranked by actual shared entities. The default exact-seed API remains unchanged. Client-side dashed co-mention links represent counts of shared retrieved documents.

## Limitations

Publisher access and feed quality vary. OpenSearch indexing is optional; indexed retrieval is not implemented. In-memory jobs do not survive restarts. Publication dates may be unknown. Production acceptance requires browser, ingestion and graph correctness tests.
