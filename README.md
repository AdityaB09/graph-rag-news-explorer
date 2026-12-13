# Graph-RAG News Explorer

A news retrieval and document-entity graph exploration workspace. The current summary is deterministic graph analytics, not LLM-generated answers.

## Architecture

```mermaid
flowchart LR
  UI[Next.js / D3] --> API[FastAPI]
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
4. Inspect documents, entity mentions and graph summary.
5. Try topic, approved HTTPS article or RSS ingestion. Wait for the job status.

## Configuration

Backend: set DATABASE_URL (required), REDIS_URL (optional), EMBED_DISABLED=1 and INDEX_DISABLED=1 for low-memory hosting. NEWS_ALLOWED_HOSTS can extend the trusted source list. Never commit credentials. Rotate any previously exposed database credentials with the provider.

Frontend: set NEXT_PUBLIC_API_BASE to the backend origin. The same-origin /engine proxy forwards API requests.

Local backend: install services/api/requirements.txt in a virtual environment; from services/api run `uvicorn app.main:app --port 8080`. Use a separate development PostgreSQL database. Frontend: from services/frontend run `npm install` then `npm run dev` (set NEXT_PUBLIC_API_BASE=http://localhost:8080).

## API

GET /health, GET /search?q=..., GET /admin/recent_docs, GET /admin/entities, POST /graph/expand, POST /ingest/topic, POST /ingest/rss, POST /ingest/url, GET /jobs/{id}. The public destructive flush route is removed. Graph edges represent document mentions, not verified causal relations.

## Limitations

Publisher access and feed quality vary. OpenSearch indexing is optional; indexed retrieval is not implemented. In-memory jobs do not survive restarts. Publication dates may be unknown. Production acceptance requires browser, ingestion and graph correctness tests.
