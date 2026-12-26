import os


def _load_dotenv(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.partition("=")
                    os.environ.setdefault(key.strip(), value.strip())
    except FileNotFoundError:
        pass


_load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

SARVAM_API_KEY = os.getenv("SARVAM_API_KEY", "")
ELEVENLABS_API_KEY = os.getenv("ELEVENLABS_API_KEY", "")
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")

INDEX_DIR = os.getenv("INDEX_DIR", os.path.join(os.path.dirname(__file__), "index"))
# ============ Swappable data source ============
# The ONLY thing you change to swap the corpus. Local path or Hugging Face
# dataset-file URL (e.g. a .db file in a dataset repo). HF download is cached
# under backend/data/ and reuses HF_TOKEN from .env when present.
DB_SOURCE = os.getenv(
    "DB_SOURCE",
    "https://huggingface.co/datasets/0w0-v/tamil-full-db/resolve/main/tamil_full.db",
)
# DB schema knobs — defaults match the shipped DB_SOURCE (tamil_full.db).
# Set any of these to fit a different corpus; "" = that column/table is absent
# and the adapter skips it (pid falls back to rowid, FTS/vector fall back to off).
#
# tamil_full.db real layout:
#   passages(passage_pk, text_hash, text)      <- main corpus table
#   passage_fts                                 <- FTS5, external-content, rowids == passages
#   passage_vec_base(id, vector BLOB) + passage_vec idx  <- vectors, SEPARATE table
DB_TABLE = os.getenv("DB_TABLE", "passages")
DB_TEXT_COL = os.getenv("DB_TEXT_COL", "text")
# Vectors in this corpus sit in a separate parallel-table index (passage_vec_base),
# not a column on passages, so the column-based adapter leaves this empty and
# relies on the fast FTS5 pre-filter path instead. Set this if your corpus stores
# the vector as a BLOB column on DB_TABLE.
DB_VEC_COL = os.getenv("DB_VEC_COL", "")
DB_PID_COL = os.getenv("DB_PID_COL", "passage_pk")
DB_POS_COL = os.getenv("DB_POS_COL", "")
DB_FTS_TABLE = os.getenv("DB_FTS_TABLE", "passage_fts")  # FTS5 table with matching rowids

HF_TOKEN = os.getenv("HF_TOKEN", "")

EMBED_MODEL = "BAAI/bge-small-en-v1.5"
EMBED_DIM = 384

TOP_K = int(os.getenv("TOP_K", "5"))
OFF_TOPIC_THRESHOLD = float(os.getenv("OFF_TOPIC_THRESHOLD", "0.70"))
GROUNDING_MIN_OVERLAP = float(os.getenv("GROUNDING_MIN_OVERLAP", "0.12"))

STT_TIMEOUT = 25.0
LLM_TIMEOUT = 20.0
RETRIES = 2

STRATEGIES = ("hybrid-semantic", "hierarchical", "metadata-aware")
PROVIDERS = ("sarvam", "elevenlabs")
