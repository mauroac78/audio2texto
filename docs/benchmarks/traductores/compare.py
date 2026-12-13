"""Comparación de traductores para Audio2text (prueba aparte, no forma parte de la app).

Uso, dentro de la imagen audio2text-prueba-traductores:
  python3.11 compare.py run <motor>    # argos | madlad | hymt3-1.8b | hymt3-7b | translategemma-4b
  python3.11 compare.py score          # chrF + COMET de todo lo corrido

Cada motor corre en su propio proceso (contenedor) para que la memoria de la GPU arranque limpia.
Resultados en /work/out/<motor>.json; puntajes en /work/out/scores.json.
"""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, "/backend")

WORK = Path("/work")
OUT = WORK / "out"
DATA = WORK / "data"
JOBS = Path("/jobs")
MODELS = Path("/models")

NTREX_STEP = 10  # una oración de cada 10: 200 oraciones de noticias por dirección
TRANSCRIPTS = {
    # id de la transcripción: (idioma origen, idioma destino)
    "36f4aa6c-0771-4b4a-971b-ae4c9a4d72ab": ("es", "en"),
    "47720afd-9541-4c65-ac0a-2bdca66c7888": ("en", "es"),
}
TRANSCRIPT_BLOCKS = 15
LANG_NAME = {"es": "Spanish", "en": "English"}


# --------------------------------------------------------------------------- datos de prueba
def load_sets() -> dict[str, dict]:
    eng = (DATA / "newstest2019-src.eng.txt").read_text(encoding="utf-8").splitlines()
    spa = (DATA / "newstest2019-ref.spa.txt").read_text(encoding="utf-8").splitlines()
    idx = list(range(0, len(eng), NTREX_STEP))
    sets = {
        "noticias en→es": {"src": "en", "tgt": "es", "texts": [eng[i] for i in idx], "refs": [spa[i] for i in idx]},
        "noticias es→en": {"src": "es", "tgt": "en", "texts": [spa[i] for i in idx], "refs": [eng[i] for i in idx]},
    }
    from app.pipeline.translation.chunking import group_segments_for_translation
    from app.pipeline.types import JobResultPayload

    for job_id, (src, tgt) in TRANSCRIPTS.items():
        payload = JobResultPayload.from_dict(
            json.loads((JOBS / job_id / "result.json").read_text(encoding="utf-8"))
        )
        blocks = group_segments_for_translation(payload.segments, max_tokens=256)[:TRANSCRIPT_BLOCKS]
        sets[f"transcripción {src}→{tgt}"] = {
            "src": src, "tgt": tgt, "job_id": job_id,
            "texts": [b.text for b in blocks], "refs": None,
        }
    return sets


# --------------------------------------------------------------------------- memoria de la GPU
class GpuSampler:
    """Toma la memoria usada de la GPU (toda la placa) cada 0,25 s; vale también para CTranslate2."""

    def __init__(self) -> None:
        self.peak = 0
        self._stop = threading.Event()
        self.base = self._read()

    @staticmethod
    def _read() -> int:
        try:
            out = subprocess.run(
                ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=5,
            ).stdout
            return int(out.strip().splitlines()[0])
        except Exception:
            return 0

    def __enter__(self) -> "GpuSampler":
        def loop() -> None:
            while not self._stop.is_set():
                self.peak = max(self.peak, self._read())
                time.sleep(0.25)

        self._t = threading.Thread(target=loop, daemon=True)
        self._t.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._stop.set()
        self._t.join()

    @property
    def used_mb(self) -> int:
        return max(0, self.peak - self.base)


# --------------------------------------------------------------------------- motores
class AppEngine:
    """Los motores tal como los usa la app (Argos, MADLAD por CTranslate2)."""

    def __init__(self, name: str) -> None:
        from app.pipeline.translation.engines import ArgosTranslationEngine, CTranslate2TranslationEngine

        self.note = ""
        if name == "argos":
            self.engine = ArgosTranslationEngine(packages_dir=MODELS / "translation" / "argos-opus")
            self.note = "OPUS-MT por CTranslate2, como en la app"
        else:
            ct2_root = WORK / "ct2"
            target = ct2_root / "translation" / "madlad400-3b-mt"
            if not (target / "model.bin").exists():
                convert_madlad(target)
            self.engine = CTranslate2TranslationEngine(
                backend_name="madlad", models_dir=ct2_root, device="cuda", compute_type="int8_float16"
            )
            self.note = "CTranslate2 int8_float16 (convertido para la prueba)"

    def translate(self, texts: list[str], src: str, tgt: str) -> list[str]:
        return self.engine.translate_texts(texts, source_lang=src, target_lang=tgt)


def convert_madlad(target: Path) -> None:
    from huggingface_hub import snapshot_download

    snap = Path(snapshot_download("google/madlad400-3b-mt", allow_patterns=["*.json", "model.safetensors", "spiece.model"]))
    target.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ct2-transformers-converter", "--model", str(snap), "--output_dir", str(target),
         "--quantization", "float16", "--force"],
        check=True,
    )
    (target / "spiece.model").write_bytes((snap / "spiece.model").read_bytes())


class HyMT3:
    """Tencent Hy-MT3 con el prompt recomendado en su ficha; decodificación greedy para que sea repetible."""

    def __init__(self, size: str) -> None:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        repo = f"tencent/Hy-MT3-{size}"
        self.tok = AutoTokenizer.from_pretrained(repo)
        self.tok.padding_side = "left"
        if self.tok.pad_token is None:
            self.tok.pad_token = self.tok.eos_token
        if size == "7B":
            from transformers import BitsAndBytesConfig

            try:
                self.model = AutoModelForCausalLM.from_pretrained(
                    repo, quantization_config=BitsAndBytesConfig(load_in_8bit=True), device_map="cuda"
                )
                self.note = "8 bits (bitsandbytes): los pesos completos (15 GB) no entran en la GPU"
            except Exception as exc:  # noqa: BLE001
                print(f"8 bits falló ({exc!r}); pruebo 4 bits", flush=True)
                self.model = AutoModelForCausalLM.from_pretrained(
                    repo,
                    quantization_config=BitsAndBytesConfig(
                        load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16
                    ),
                    device_map="cuda",
                )
                self.note = "4 bits NF4 (bitsandbytes); 8 bits no funcionó en esta GPU"
        else:
            self.model = AutoModelForCausalLM.from_pretrained(repo, torch_dtype=torch.bfloat16, device_map="cuda")
            self.note = "bf16, pesos completos"
        self.model.eval()

    def translate(self, texts: list[str], src: str, tgt: str, batch: int = 8) -> list[str]:
        import torch

        out: list[str] = []
        for i in range(0, len(texts), batch):
            chunk = texts[i : i + batch]
            prompts = [
                self.tok.apply_chat_template(
                    [{"role": "user", "content": (
                        f"Translate the following text into {LANG_NAME[tgt]}. Note that you should only output "
                        f"the translated result without any additional explanation:\n\n{t}"
                    )}],
                    tokenize=False, add_generation_prompt=True,
                )
                for t in chunk
            ]
            enc = self.tok(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to("cuda")
            longest = max(len(self.tok(t).input_ids) for t in chunk)
            with torch.no_grad():
                gen = self.model.generate(
                    **enc, max_new_tokens=min(1024, 2 * longest + 64), do_sample=False,
                    repetition_penalty=1.05, pad_token_id=self.tok.pad_token_id,
                )
            for row in gen[:, enc["input_ids"].shape[1] :]:
                out.append(self.tok.decode(row, skip_special_tokens=True).strip())
        return out


class TranslateGemma:
    """Google TranslateGemma 4B con el formato de mensaje de su ficha (requiere acceso aprobado en HF)."""

    def __init__(self) -> None:
        import torch
        from transformers import AutoModelForImageTextToText, AutoProcessor

        repo = "google/translategemma-4b-it"
        self.proc = AutoProcessor.from_pretrained(repo)
        self.model = AutoModelForImageTextToText.from_pretrained(repo, torch_dtype=torch.bfloat16, device_map="cuda")
        self.model.eval()
        self.note = "bf16, pesos completos"

    def translate(self, texts: list[str], src: str, tgt: str) -> list[str]:
        import torch

        out: list[str] = []
        for t in texts:
            msgs = [{"role": "user", "content": [
                {"type": "text", "source_lang_code": src, "target_lang_code": tgt, "text": t}
            ]}]
            enc = self.proc.apply_chat_template(
                msgs, tokenize=True, add_generation_prompt=True, return_dict=True, return_tensors="pt"
            ).to("cuda")
            with torch.no_grad():
                gen = self.model.generate(**enc, max_new_tokens=1024, do_sample=False)
            out.append(self.proc.decode(gen[0][enc["input_ids"].shape[1] :], skip_special_tokens=True).strip())
        return out


def make_engine(name: str):
    if name in {"argos", "madlad"}:
        return AppEngine(name)
    if name == "hymt3-1.8b":
        return HyMT3("1.8B")
    if name == "hymt3-7b":
        return HyMT3("7B")
    if name == "translategemma-4b":
        return TranslateGemma()
    raise SystemExit(f"motor desconocido: {name}")


# --------------------------------------------------------------------------- correr y puntuar
def run(name: str) -> None:
    sets = load_sets()
    OUT.mkdir(parents=True, exist_ok=True)
    result: dict = {"engine": name, "sets": {}}
    with GpuSampler() as gpu:
        t0 = time.perf_counter()
        engine = make_engine(name)
        result["load_seconds"] = round(time.perf_counter() - t0, 1)
        result["note"] = getattr(engine, "note", "")
        for set_name, s in sets.items():
            t0 = time.perf_counter()
            hyps = engine.translate(s["texts"], s["src"], s["tgt"])
            secs = time.perf_counter() - t0
            words = sum(len(t.split()) for t in s["texts"])
            result["sets"][set_name] = {
                "seconds": round(secs, 1), "words_per_second": round(words / secs, 1), "outputs": hyps,
            }
            print(f"{name} · {set_name}: {secs:.1f} s", flush=True)
    result["gpu_mb"] = gpu.used_mb
    (OUT / f"{name}.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")


def score() -> None:
    import sacrebleu
    from comet import download_model, load_from_checkpoint
    from comet.encoders.xlmr import XLMREncoder

    # COMET 2.2.7 espera 3 valores de XLM-R; con transformers 5 (sin pooler) vienen 2. Mismo cálculo, por nombre.
    def _forward(self, input_ids, attention_mask, **kwargs):
        out = self.model(input_ids=input_ids, attention_mask=attention_mask, output_hidden_states=True, return_dict=True)
        h = out.last_hidden_state
        return {"sentemb": h[:, 0, :], "wordemb": h, "all_layers": out.hidden_states, "attention_mask": attention_mask}

    XLMREncoder.forward = _forward

    sets = load_sets()
    comet = load_from_checkpoint(download_model("Unbabel/wmt22-comet-da"))
    scores: dict = {}
    for f in sorted(OUT.glob("*.json")):
        if f.name in {"scores.json", "sets.json"}:
            continue
        r = json.loads(f.read_text(encoding="utf-8"))
        per: dict = {}
        for set_name, s in sets.items():
            if not s["refs"] or set_name not in r["sets"]:
                continue
            hyps = r["sets"][set_name]["outputs"]
            chrf = sacrebleu.corpus_chrf(hyps, [s["refs"]]).score
            data = [{"src": a, "mt": b, "ref": c} for a, b, c in zip(s["texts"], hyps, s["refs"])]
            c = comet.predict(data, batch_size=16, gpus=1, progress_bar=False).system_score
            per[set_name] = {"chrF": round(chrf, 1), "COMET": round(100 * c, 1)}
            print(f"{r['engine']} · {set_name}: chrF {chrf:.1f} · COMET {100 * c:.1f}", flush=True)
        scores[r["engine"]] = per
    (OUT / "scores.json").write_text(json.dumps(scores, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "sets.json").write_text(json.dumps(sets, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    if sys.argv[1] == "run":
        run(sys.argv[2])
    elif sys.argv[1] == "score":
        score()
