import json
import os
import time

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

import config
import pipeline
from indexer import load_index

app = FastAPI(title="HH-RAG Backend", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

state = {"indexes": {}, "embedder": None, "ready": False}


@app.on_event("startup")
async def startup():
    from embedder import Embedder
    state["embedder"] = Embedder()
    state["embedder"].embed_query("warmup")
    for strategy in config.STRATEGIES:
        state["indexes"][strategy] = load_index(strategy)
    state["ready"] = True


def _percentiles(values):
    if not values:
        return {}
    s = sorted(values)
    def pct(p):
        return s[max(0, int(-(-len(s) * p // 100)) - 1)]
    return {"p50": pct(50), "p70": pct(70), "p100": s[-1]}


@app.get("/health")
async def health():
    return {
        "status": "ok" if state["ready"] else "loading",
        "strategies": {k: len(v.chunks) for k, v in state["indexes"].items()},
        "model": config.EMBED_MODEL,
    }


@app.post("/api/v1/query")
async def query(
    file: UploadFile | None = File(default=None),
    text: str | None = Form(default=None),
    stt_provider: str = Form(default="sarvam"),
    chunking_strategy: str = Form(default="hybrid-semantic"),
    guardrails: bool = Form(default=True),
):
    if not state["ready"]:
        raise HTTPException(status_code=503, detail="Index still loading, retry shortly")
    audio_bytes = await file.read() if file else None
    if audio_bytes is None and not text:
        raise HTTPException(status_code=400, detail="Provide either an audio file or text")
    try:
        result = await pipeline.run_query(
            indexes=state["indexes"],
            embedder=state["embedder"],
            audio_bytes=audio_bytes,
            text=text,
            stt_provider=stt_provider,
            chunking_strategy=chunking_strategy,
            use_guardrails=guardrails,
        )
        return result
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.get("/benchmark")
async def benchmark(n: int = 30):
    bench_path = os.path.join(config.INDEX_DIR, "benchmark.jsonl")
    if not os.path.exists(bench_path):
        raise HTTPException(status_code=404, detail="benchmark.jsonl not found (only in local-index mode)")
    with open(bench_path, "r", encoding="utf-8") as f:
        queries = [json.loads(line)["query"] for line in f][:max(1, min(n, 100))]

    legs = {"embed_ms": [], "retrieve_ms": [], "generate_ms": [], "total_ms": []}
    started = time.perf_counter()
    for q in queries:
        result = await pipeline.run_query(
            indexes=state["indexes"], embedder=state["embedder"],
            text=q, chunking_strategy="hybrid-semantic",
        )
        for k in legs:
            legs[k].append(result["timings"][k])
    wall_ms = round((time.perf_counter() - started) * 1000 / len(queries))

    return {
        "n_queries": len(queries),
        "strategy": "hybrid-semantic",
        "wall_clock_avg_ms": wall_ms,
        "percentiles": {k: _percentiles(v) for k, v in legs.items()},
    }


# Serve the static frontend last: a mount at "/" catches everything not matched
# above, so API routes must be declared first or the mount shadows them.
FRONTEND_DIR = Path(__file__).resolve().parent.parent
index_file = FRONTEND_DIR / "index.html"

@app.get("/", include_in_schema=False)
async def root():
    if index_file.exists():
        return FileResponse(str(index_file))
    return {"error": "Frontend not found in repo root"}

if index_file.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
