"""Hy-MT3 load time from the models folder, apart from translation time (same docker run as run_app_engine.py)."""
import time, os, json
os.environ.setdefault("USE_HUB_KERNELS", "NO")
import torch
from transformers import AutoModelForCausalLM
from pathlib import Path
from app.pipeline.translation import create_translation_engine

p = "/models/translation/hy-mt3-1.8b"
for label in ("fría", "tibia"):
    t0 = time.time()
    m = AutoModelForCausalLM.from_pretrained(p, dtype=torch.bfloat16, local_files_only=True).to("cuda")
    torch.cuda.synchronize()
    print(f"carga {label}: {time.time()-t0:.1f} s"); del m; torch.cuda.empty_cache()
news = json.loads(Path("/apptest/news.json").read_text(encoding="utf-8"))
eng = create_translation_engine("hymt3", models_dir=Path("/models"), device="cuda")
for name, s in news.items():
    t0 = time.time(); eng.translate_texts(s["texts"], s["src"], s["tgt"]); dt = time.time() - t0
    print(f"{name}: {dt:.1f} s con carga tibia, {sum(len(t.split()) for t in s['texts'])} palabras")
