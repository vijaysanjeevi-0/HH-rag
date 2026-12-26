"""Swappable data source: query a SQLite DB instead of local .npz/.jsonl index files.

The whole app hangs off one knob in config.py -- DB_SOURCE (a local path or an
Hugging Face dataset-file URL). Point it at any other corpus and the pipeline,
guardrails, LLM and frontend follow it, unchanged.

Expected DB schema (names all come from config, "" = column/table not present):
  DB_TABLE      main table: rowid + DB_TEXT_COL + optional DB_VEC_COL / DB_PID_COL / DB_POS_COL
  DB_VEC_COL    BLOB of little-endian float32
  DB_FTS_TABLE  FTS5 table whose rowids match DB_TABLE's rowids (retrieval pre-filter;
                without it, search falls back to a memory-safe full vector scan)
"""
import os
import re
import sqlite3

import numpy as np

import config


def resolve_db(source):
    """Local path passes through; http(s) URL is downloaded once and cached under
    backend/data/ (gitignored), reusing HF_TOKEN from .env when set."""
    if not source.startswith("http"):
        return source
    name = os.path.basename(source.split("?")[0]) or "corpus.db"
    dest = os.path.join(os.path.dirname(__file__), "data", name)
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    import httpx
    token = os.environ.get("HF_TOKEN", "")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    print(f"Fetching DB {source} -> {dest} (once, then cached) ...", flush=True)
    with httpx.stream("GET", source, headers=headers, follow_redirects=True, timeout=None) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                f.write(chunk)
    return dest


_TOKEN = re.compile(r"\w+", re.UNICODE)


class _Count:
    """Lets /health's len(index.chunks) report the DB's row count without holding rows."""

    def __init__(self, n):
        self.n = n

    def __len__(self):
        return self.n


class DbIndex:
    """Same search()/texts_for() interface as indexer.VectorIndex, backed by a SQLite DB."""

    def __init__(self, strategy, conn, count):
        self.strategy = strategy
        self.conn = conn
        self.chunks = _Count(count)

    def search(self, qvec, k, text=None):
        cand = self._fts_candidates(text, k)
        if cand is not None:
            if not cand:
                return []  # FTS5 found nothing to match -> pipeline refuses instead of guessing
            q = np.asarray(qvec, dtype=np.float32).ravel() if config.DB_VEC_COL else None
            return self._score_rows(q, cand, k)
        if config.DB_VEC_COL:
            return self._full_scan_topk(np.asarray(qvec, dtype=np.float32).ravel(), k)
        return []

    def _fts_candidates(self, text, k):
        if not config.DB_FTS_TABLE:
            return None
        toks = list(dict.fromkeys(_TOKEN.findall(text or "")))[:20]
        if not toks:
            return None
        fts = config.DB_FTS_TABLE
        match = " OR ".join(f'"{t}"' for t in toks)
        cur = self.conn.execute(
            f"SELECT rowid FROM {fts} WHERE {fts} MATCH ? ORDER BY rank LIMIT ?",
            (match, k * 20),
        )
        return [r[0] for r in cur.fetchall()]

    def _score_rows(self, q, rowids, k):
        table, text, vec = config.DB_TABLE, config.DB_TEXT_COL, config.DB_VEC_COL
        ph = ",".join("?" for _ in rowids)
        cols = f"rowid, {text}" + (f", {vec}" if vec else "")
        rows = self.conn.execute(
            f"SELECT {cols} FROM {table} WHERE rowid IN ({ph})", rowids
        ).fetchall()
        if vec:
            vecs = np.stack([np.frombuffer(r[2], dtype=np.float32) for r in rows])
            sc = vecs @ q
            top = np.argpartition(-sc, min(k, len(rows)) - 1)[:k]
            top = top[np.argsort(-sc[top])]
            return [(int(rows[i][0]), float(sc[i])) for i in top]
        # FTS-only (no vector column): score by BM25 rank — that is the order the
        # FTS candidate list (rowids) came back, NOT the order a WHERE rowid IN(...)
        # scan returns rows, so keep the candidate order explicitly.
        present = {r[0] for r in rows}
        return [(int(rid), 1.0 / (i + 1)) for i, rid in enumerate(rowids[:k]) if rid in present]

    def _full_scan_topk(self, q, k):
        """Memory-safe brute force over the whole vector table, used only when the DB
        ships no FTS pre-filter. shortcut: slow (minutes) on huge corporums;
        upgrade once the DB has an FTS table."""
        vec = config.DB_VEC_COL
        cur = self.conn.execute(f"SELECT rowid, {vec} FROM {config.DB_TABLE}")
        best = []  # (score, rowid) desc, capped at k
        while True:
            batch = cur.fetchmany(20_000)
            if not batch:
                break
            vecs = np.stack([np.frombuffer(r[1], dtype=np.float32) for r in batch])
            sc = vecs @ q
            cutoff = best[-1][0] if len(best) >= k else float("-inf")
            cand = np.nonzero(sc > cutoff)[0]
            best = sorted(
                [(float(sc[i]), int(batch[i][0])) for i in cand] + best,
                reverse=True,
            )[:k]
        # kept as (score, rowid) for the sort; return (rowid, score) to match
        # _score_rows and the pipeline/guardrails/texts_for that consume hits.
        return [(rid, s) for s, rid in best]

    def texts_for(self, hits, expand_parents=True):
        if not hits:
            return []
        pid_c, pos_c = config.DB_PID_COL, config.DB_POS_COL
        cols = ["rowid", config.DB_TEXT_COL]
        if pid_c:
            cols.append(pid_c)
        if pos_c:
            cols.append(pos_c)
        ph = ",".join("?" for _ in hits)
        rows = self.conn.execute(
            f"SELECT {', '.join(cols)} FROM {config.DB_TABLE} WHERE rowid IN ({ph})",
            [h[0] for h in hits],
        ).fetchall()
        by_id = {r[0]: r for r in rows}
        out = []
        for rowid, score in hits:
            r = by_id.get(rowid)
            if r is None:
                continue
            j = 1
            text = r[j]
            j += 1
            pid = r[j] if pid_c else str(rowid)
            j += 1
            pos = r[j] if pos_c else None
            out.append(
                {
                    "score": round(float(score), 4),
                    "passage_id": pid,
                    "position": pos,
                    "text": text,
                }
            )
        return out


def load_db_index(strategy, db_path):
    path = resolve_db(db_path)
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.OperationalError:
        # WAL-mode DB may refuse a pure read-only open; fall back (still only reads).
        conn = sqlite3.connect(path)
    n = conn.execute(f"SELECT COUNT(*) FROM {config.DB_TABLE}").fetchone()[0]
    return DbIndex(strategy, conn, n)
