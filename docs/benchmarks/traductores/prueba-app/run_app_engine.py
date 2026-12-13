"""Run the app's own Hy-MT3 engine inside the worker image, on news sentences only.

docker run --rm --gpus all --entrypoint python -e PYTHONPATH=/app/backend -e PYTHONIOENCODING=utf-8 \
  -v <models>:/models:ro -v <this folder>:/apptest:ro audio2text-worker-gpu:latest \
  /apptest/run_app_engine.py /apptest
news.json: {"noticias en→es": {"src","tgt","texts"}, ...}; bench.json: the benchmark's outputs to compare.
"""
import json, sys, time
from pathlib import Path

import torch, transformers
from app.pipeline.translation import create_translation_engine
from app.models.manager import ModelManager
from app.core.config import Settings

here = Path(sys.argv[1])
news = json.loads((here / "news.json").read_text(encoding="utf-8"))
bench = json.loads((here / "bench.json").read_text(encoding="utf-8"))
print("transformers", transformers.__version__, "| torch", torch.__version__, "| cuda", torch.cuda.is_available())

settings = Settings(models_dir=Path("/models"), translator_backend="hymt3")
caps = ModelManager(settings).get_capabilities()
print("translators:", [t["id"] for t in caps["translators"]], "default:", caps["default_translator"])

engine = create_translation_engine("hymt3", models_dir=Path("/models"), device="cuda", offline=True)
for name, s in news.items():
    torch.cuda.reset_peak_memory_stats()
    t0 = time.time()
    out = engine.translate_texts(s["texts"], s["src"], s["tgt"])
    dt = time.time() - t0
    words = sum(len(t.split()) for t in s["texts"])
    same = sum(a.strip() == b.strip() for a, b in zip(out, bench[name]))
    print(f"{name}: {len(out)} oraciones en {dt:.1f} s (con carga) · {words/dt:.0f} palabras/s · "
          f"VRAM pico {torch.cuda.max_memory_allocated()/2**30:.1f} GB · idénticas al benchmark {same}/{len(out)}")
