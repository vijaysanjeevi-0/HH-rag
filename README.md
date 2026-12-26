# HH-RAG

Voice-enabled Retrieval-Augmented Generation system built for **HH Goa 2026 — Shortlisting Task 2**.

Speak a question -> the pipeline transcribes it, retrieves relevant context from the [MSMARCO-XI](https://huggingface.co/datasets/ai4bharat/MSMARCO-XI) dataset, and returns a grounded answer.

**Pipeline shape:** Voice input -> Speech-to-text -> Chunking / Vector retrieval -> Answer generation

## Features

- Voice capture in the browser (WebM/Opus via MediaRecorder)
- Audio file upload as an alternative to the mic — WAV / MP3 / M4A / OGG / WebM / FLAC, capped at 5MB client-side (well within every STT provider's sync limits; ~2.5 min WAV / ~8 min MP3)
- Three pluggable STT providers: Sarvam AI (primary), ElevenLabs Scribe and Groq Whisper (fallbacks)
- Multiple chunking strategies: hybrid semantic + overlap, hierarchical parent-child, metadata-aware
- Grounding guardrails: unsafe-input blocking, off-topic refusal with reasons, hallucination checks
- Live latency analytics: per-query E2E latency plus true P50 / P70 / P100 percentiles (persisted in localStorage)
- Pipeline Trace: per-leg telemetry rendered as a proportional timeline (STT -> Embed -> Retrieve -> Generate) after every query, with an in-flight indicator while executing
- On-device query history: last 20 request/response records with full per-leg timings plus the STT provider and chunking strategy used, persisted in localStorage; click any record to replay its transcript, answer, status chips, provider/strategy badges and pipeline trace — docks into its own left rail on wide screens (≥1280px), three-column layout
- RAG Core stat card: embed + retrieve per query against the <200 ms target (green when inside SLA)
- Dual themes: one-click Dawn / Dusk switch across the entire UI

## Tech stack

| Layer     | Tech                                  |
| --------- | ------------------------------------- |
| Frontend  | Plain HTML/CSS/JS, no build step      |
| Backend   | FastAPI, fastembed embeddings, Groq LLM — deployed on Render |
| Dataset   | ai4bharat/MSMARCO-XI                  |

## Architecture

Everything heavy runs on free cloud machines - user devices only ever need a browser.

```
Phone / Tablet / Laptop        Netlify                Backend (Render free VM)
(just a browser)               (static files)         (ragi-3f8o.onrender.com)
      |                            |                        |
   open link --------------> loads UI (~2 MB)                  |
   record audio -------------------|-------------> POST /api/v1/query
       |                            |                      vector index in
       |                            |                      *server* RAM,
       |<--------------- answer JSON <-------------------- search runs there
```

- **User devices** run nothing but a browser: mic in, speaker out. No install, no local compute.
- **Netlify** serves the static UI from a CDN - any device that can open a URL works.
- **Backend** loads all three pre-built vector indexes into its own RAM once at boot; every query
  from every device is answered by that machine. We own zero servers.

## Free-tier budget

The entire system runs on free tiers - no credit card anywhere in the chain.

| Layer           | Service                       | Free limit                        | In practice                                          |
| --------------- | ----------------------------- | --------------------------------- | ---------------------------------------------------- |
| Frontend host   | Netlify                       | 100 GB bandwidth / month          | App is ~2 MB -> ~50,000 visits / month               |
| Backend host    | Render web service            | 750 instance-hours / month        | Enough to run one always-on service                  |
| Keep-alive      | GitHub Actions cron           | Unlimited on public repos         | Ping `/health` every 10 min so Render never sleeps   |
| Retrieval       | In-memory index               | Container CPU/RAM                 | P50 retrieval <5 ms; thousands of queries/day easily |
| Speech-to-text  | Sarvam primary; ElevenLabs + Groq Whisper fallbacks | Monthly quotas per provider | One provider dies mid-demo -> switch in one click    |
| Answer LLM      | Groq (`openai/gpt-oss-20b`)   | Generous free token quota         | JSON-mode grounded answers, retries + timeouts       |

STT is the only metered layer, and it has two independent backups.

## Measured latency (live `/benchmark?n=30`, hybrid-semantic, warm Render instance — Aug 22)

| Leg                | P50     | P70     | P100    |
| ------------------ | ------- | ------- | ------- |
| Embed query        | 180 ms  | 204 ms  | 232 ms  |
| Vector retrieval   | **0 ms**| **0 ms**| **85 ms**|
| LLM generation     | 776 ms  | 854 ms  | 2302 ms |

Chunking runs offline at index-build time, so the online "RAG core" is query
embedding + vector search: **P50 ≈ 180 ms**, with the vector search leg itself
at 0–4 ms — comfortably inside the 200 ms target. End-to-end time is dominated
by external STT/LLM API round-trips, which are reported honestly per query in
the UI (the embedder is warmed at boot so the first judge query doesn't pay a
cold-start penalty).

## Getting started

Prereqs: Python 3.12+ (backend). No Node / npm needed — the frontend is plain static files.

```bash
# Frontend: static files at repo root (index.html + js/ + css/)
# Serve them from the same origin as the backend (fetch paths are relative),
# e.g. uvicorn app:app --port 8000 in backend/ and mount index.html at root.
```

```bash
# Backend (optional locally - a live one already runs at ragi-3f8o.onrender.com)
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
SARVAM_API_KEY=... GROQ_API_KEY=... .venv/bin/python -m uvicorn app:app --port 8000
```

To point the app at your own backend, the frontend must be served from the
backend's origin (all fetch paths are relative). There is no `.env` anymore —
the React/Vite toolchain was replaced by static files.

## Project structure

```
index.html      # Voice pipeline UI: capture, config, transcript, answers, latency stats
js/             # app.js (pipeline UI + fetch calls), tailwind.js (class helper, no build)
css/style.css   # Themes, trace and stat-card styles
backend/
├── app.py         # FastAPI: POST /api/v1/query, GET /health, GET /benchmark; serves the static frontend
├── config.py      # All knobs incl. DB_SOURCE — the single value that swaps the data source
├── pipeline.py    # Harness: orchestration, retries, per-leg timings, error recovery
├── chunking.py    # The three chunking strategies
├── indexer.py     # In-memory vector search over pre-built indexes (used when DB_SOURCE is empty)
├── db_index.py    # Swappable SQLite data source (FTS5 + vectors) queried from DB_SOURCE
├── embedder.py    # Query embedding (fastembed local, CPU ONNX)
├── stt.py         # Sarvam / ElevenLabs / Groq Whisper clients
├── llm.py         # Groq client, strict-JSON grounded generation
├── guardrails.py  # Unsafe-input blocklist, off-topic gate, grounding checks
├── build_index.py # Rebuilds local indexes from MSMARCO-XI parquet (optional, when DB_SOURCE is empty)
├── .env           # Gitignored — API keys + HF_TOKEN (for HF DB download); see .env.example
├── .env.example   # Committed template — copy to .env and fill in
└── index/         # Committed artifacts: 3 strategies x (embeddings + chunks) ~8 MB
```

## Swapping the data source

`backend/config.py` → `DB_SOURCE` is the only value that changes when you point the
app at a different corpus. Set it to a local SQLite path or a Hugging Face
dataset-file URL (`https://huggingface.co/datasets/<org>/<repo>/resolve/main/<file>.db`).
HF downloads are cached once under `backend/data/` (gitignored) and use `HF_TOKEN`
from `.env` when set.

The DB must be a SQLite file with a table whose rows carry the text and, optionally,
a float32 embedding BLOB and an FTS5 table for lexical pre-filtering. The expected
table/column names are the `DB_*` constants in `config.py` — the defaults already
match the shipped corpus (`passages`, `text`, `passage_fts`), so it works with no
extra setup; set those to your DB's actual names when you swap corpora (empty
string = that column/table is absent and the adapter skips it). Everything
downstream (pipeline, guardrails, LLM, frontend) is unchanged.

## Status

- [x] Frontend client (this repo)
- [x] STT integration (Sarvam primary, ElevenLabs + Groq Whisper fallbacks)
- [x] Chunking + vector indexing over MSMARCO-XI (three strategies, committed indexes)
- [x] Retrieval harness with retries / structured I/O / per-leg telemetry
- [x] Guardrails: unsafe-input blocklist, off-topic refusal with reasons, grounding checks
- [x] Latency validation: 30-query benchmark, P50/P70/P100 published above

## Team — SVM Gladiators
